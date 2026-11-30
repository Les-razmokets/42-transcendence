import { TableJoinPayload, TableLeavePayload } from "@transcendence/shared";
import { IsUUID } from "class-validator";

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