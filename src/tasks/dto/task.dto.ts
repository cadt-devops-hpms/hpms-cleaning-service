import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TaskPriority, TaskStatus, TaskType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Staff can create these by hand; CHECKOUT_CLEANING is created only by the check-out event. */
export const MANUAL_TASK_TYPES = [TaskType.ROUTINE_CLEANING, TaskType.MAINTENANCE] as const;
export type ManualTaskType = (typeof MANUAL_TASK_TYPES)[number];

export class CreateTaskDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  roomId!: string;

  @ApiPropertyOptional({ example: '101' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Za-z0-9-]{1,10}$/, { message: 'roomNumber must be 1-10 letters, digits or -' })
  roomNumber?: string;

  @ApiProperty({ enum: MANUAL_TASK_TYPES, example: TaskType.MAINTENANCE })
  @IsIn(MANUAL_TASK_TYPES, { message: 'type must be ROUTINE_CLEANING or MAINTENANCE' })
  type!: ManualTaskType;

  @ApiPropertyOptional({ enum: TaskPriority, enumName: 'TaskPriority', default: TaskPriority.MEDIUM })
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({
    default: false,
    description: 'MAINTENANCE only: true takes the room OUT_OF_SERVICE until the task is completed',
  })
  @IsOptional()
  @IsBoolean()
  blocksOccupancy?: boolean;

  @ApiPropertyOptional({ example: 'Srey Pov', maxLength: 80 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(2, 80)
  assignedStaffName?: string;

  @ApiPropertyOptional({ example: 'Air conditioner leaking', maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class ListTasksQuery {
  @ApiPropertyOptional({ enum: TaskStatus, enumName: 'TaskStatus' })
  @IsOptional()
  @IsEnum(TaskStatus)
  status?: TaskStatus;

  @ApiPropertyOptional({ enum: TaskType, enumName: 'TaskType' })
  @IsOptional()
  @IsEnum(TaskType)
  type?: TaskType;

  @ApiPropertyOptional({ enum: TaskPriority, enumName: 'TaskPriority' })
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  roomId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 500, default: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit: number = 100;
}

export class AssignTaskDto {
  @ApiProperty({ example: 'Srey Pov', minLength: 2, maxLength: 80 })
  @Transform(trim)
  @IsString()
  @Length(2, 80)
  assignedStaffName!: string;
}

export class CompleteTaskDto {
  @ApiPropertyOptional({ example: 'Srey Pov', description: 'Who did the work; defaults to the assignee' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(2, 80)
  completedBy?: string;
}

export class TaskResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) roomId!: string;
  @ApiProperty({ type: String, nullable: true, example: '101' }) roomNumber!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) reservationId!: string | null;
  @ApiProperty({ enum: TaskType, enumName: 'TaskType' }) type!: TaskType;
  @ApiProperty({ enum: TaskPriority, enumName: 'TaskPriority' }) priority!: TaskPriority;
  @ApiProperty({ enum: TaskStatus, enumName: 'TaskStatus' }) status!: TaskStatus;
  @ApiProperty() blocksOccupancy!: boolean;
  @ApiProperty({ type: String, nullable: true }) assignedStaffName!: string | null;
  @ApiProperty({ type: String, nullable: true }) notes!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) triggeredByEventId!: string | null;
  @ApiProperty({ type: Date, nullable: true }) startedAt!: Date | null;
  @ApiProperty({ type: Date, nullable: true }) completedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}
