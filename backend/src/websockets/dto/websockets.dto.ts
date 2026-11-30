import {
  StaffJoinPayload,
  StaffLeavePayload,
  TableJoinPayload,
  TableLeavePayload,
} from '@transcendence/shared';
import { IsUUID } from 'class-validator';

export class TableJoinDto implements TableJoinPayload {
  @IsUUID()
  tableId: string;

  @IsUUID()
  casinoId: string;
}

export class TableLeaveDto implements TableLeavePayload {
  @IsUUID()
  tableId: string;
}

export class StaffJoinDto implements StaffJoinPayload {
  @IsUUID()
  casinoId: string;
}

export class StaffLeaveDto implements StaffLeavePayload {
  @IsUUID()
  casinoId: string;
}
