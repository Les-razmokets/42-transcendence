import {
  Get,
  Post,
  HttpCode,
  SerializeOptions,
  Param,
  Query,
  Controller,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FloorDayQueryDto } from '../tables/dto/floor-day-query.dto';
import { RequireCasinoRole } from '../casinos/utils/casinos-role.decorator';
import { ReservationsService } from './reservations.service';
import {
  floorReservationSchema,
  FloorReservationInput,
  reservationSchema,
  ReservationInput,
} from '@transcendence/shared';

@SerializeOptions({ schema: floorReservationSchema })
@Controller('casinos/:casinoId/reservations')
export class CasinoReservationsController {
  constructor(private readonly reservationsService: ReservationsService) {}

  // Liste les réservations actives d'une journée casino, pour le staff (FLOOR
  // minimum).
  @RequireCasinoRole('FLOOR')
  @Get()
  findForFloor(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Query() query: FloorDayQueryDto,
  ): Promise<FloorReservationInput[]> {
    return this.reservationsService.findForFloor(casinoId, query.day);
  }

  // Check-in : le joueur est arrivé et s'installe à sa place.
  @SerializeOptions({ schema: reservationSchema })
  @RequireCasinoRole('FLOOR')
  @Post(':id/seat')
  @HttpCode(200)
  markAsSeated(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ReservationInput> {
    return this.reservationsService.updateSeatedForFloor(casinoId, id);
  }

  // Check-out : le joueur quitte la table et libère sa place.
  @SerializeOptions({ schema: reservationSchema })
  @RequireCasinoRole('FLOOR')
  @Post(':id/leave')
  @HttpCode(200)
  markAsLeft(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ReservationInput> {
    return this.reservationsService.updateLeavedForFloor(casinoId, id);
  }

  // Marque la réservation en no-show : le joueur ne s'est pas présenté.
  @SerializeOptions({ schema: reservationSchema })
  @RequireCasinoRole('FLOOR')
  @Post(':id/no-show')
  @HttpCode(200)
  markAsNotShowed(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ReservationInput> {
    return this.reservationsService.updateNotShowedForFloor(casinoId, id);
  }
}
