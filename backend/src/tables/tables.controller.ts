import {
  Body,
  Controller,
  ParseUUIDPipe,
  ParseIntPipe,
  Post,
  Get,
  Param,
  SerializeOptions,
  Put,
  Delete,
  HttpCode,
  Patch,
} from '@nestjs/common';
import { TablesService } from './tables.service';
import { CreateTableDto } from './dto/create-table.dto';
import { TableStateDto } from './dto/table-state.dto';
import { PutTableDto } from './dto/put-table.dto';
import { SeatStatusDto } from './dto/seat-status.dto';
import { tableSchema, type Table } from '@transcendence/shared';
import { RequireCasinoRole } from '../casinos/utils/casinos-role.decorator';

@SerializeOptions({ schema: tableSchema })
@Controller('casinos/:casinoId/tables')
export class TablesController {
  constructor(private readonly tablesService: TablesService) {}

  // Crée une table dans le casino (OWNER uniquement).
  @RequireCasinoRole('OWNER')
  @Post()
  createTable(
    @Body() dto: CreateTableDto,
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
  ): Promise<Table> {
    return this.tablesService.create(casinoId, dto);
  }

  // Renvoie une table du casino avec ses places.
  @Get(':id')
  async findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
  ): Promise<Table> {
    return await this.tablesService.findById(casinoId, id);
  }

  // Liste les tables du casino.
  @Get()
  async findAll(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
  ): Promise<Table[]> {
    return await this.tablesService.findAll(casinoId);
  }

  // Supprime une table du casino (OWNER uniquement).
  @RequireCasinoRole('OWNER')
  @Delete(':id')
  @HttpCode(204)
  async deleteTable(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    await this.tablesService.deleteTable(casinoId, id);
  }

  // Remplace la configuration d'une table (OWNER uniquement).
  @RequireCasinoRole('OWNER')
  @Put(':id')
  async updateTable(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Body() dto: PutTableDto,
  ): Promise<Table> {
    return await this.tablesService.updateTable(casinoId, id, dto);
  }

  // Met à jour l'état en direct d'une table, pour le staff (FLOOR minimum).
  @RequireCasinoRole('FLOOR')
  @Patch(':id/state')
  async updateState(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Body() dto: TableStateDto,
  ): Promise<Table> {
    return await this.tablesService.updateState(casinoId, id, dto);
  }

  // Change le statut d'une place, pour le staff (FLOOR minimum).
  @RequireCasinoRole('FLOOR')
  @Patch(':id/seats/:seatNumber')
  async updateSeat(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Param('id', new ParseUUIDPipe()) tableId: string,
    @Param('seatNumber', new ParseIntPipe()) seatNumber: number,
    @Body() dto: SeatStatusDto,
  ): Promise<Table> {
    return await this.tablesService.updateSeat(
      casinoId,
      tableId,
      seatNumber,
      dto,
    );
  }
}
