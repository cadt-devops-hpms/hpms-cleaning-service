import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Task } from '@prisma/client';
import { AssignTaskDto, CompleteTaskDto, CreateTaskDto, ListTasksQuery, TaskResponse } from './dto/task.dto';
import { TasksService } from './tasks.service';

const uuid = new ParseUUIDPipe();

@ApiTags('tasks')
@ApiBadRequestResponse({ description: 'Validation failed' })
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  @ApiOkResponse({ type: [TaskResponse], description: 'URGENT / HIGH first, then oldest first' })
  list(@Query() query: ListTasksQuery): Promise<Task[]> {
    return this.tasks.list(query);
  }

  @Get(':id')
  @ApiOkResponse({ type: TaskResponse })
  @ApiNotFoundResponse({ description: 'Task not found' })
  findOne(@Param('id', uuid) id: string): Promise<Task> {
    return this.tasks.findOne(id);
  }

  @Post()
  @ApiCreatedResponse({
    type: TaskResponse,
    description: 'MAINTENANCE publishes maintenance.task.created',
  })
  create(@Body() dto: CreateTaskDto): Promise<Task> {
    return this.tasks.create(dto);
  }

  @Patch(':id/assign')
  @ApiOkResponse({ type: TaskResponse })
  @ApiNotFoundResponse({ description: 'Task not found' })
  @ApiConflictResponse({ description: 'Task is COMPLETED or CANCELLED' })
  assign(@Param('id', uuid) id: string, @Body() dto: AssignTaskDto): Promise<Task> {
    return this.tasks.assign(id, dto.assignedStaffName);
  }

  @Patch(':id/start')
  @ApiOkResponse({ type: TaskResponse })
  @ApiNotFoundResponse({ description: 'Task not found' })
  @ApiConflictResponse({ description: 'Task is not PENDING' })
  start(@Param('id', uuid) id: string): Promise<Task> {
    return this.tasks.start(id);
  }

  @Patch(':id/complete')
  @ApiOkResponse({
    type: TaskResponse,
    description: 'Publishes cleaning.task.completed, or maintenance.task.resolved for MAINTENANCE',
  })
  @ApiNotFoundResponse({ description: 'Task not found' })
  @ApiConflictResponse({ description: 'Task is COMPLETED or CANCELLED' })
  complete(@Param('id', uuid) id: string, @Body() dto: CompleteTaskDto): Promise<Task> {
    return this.tasks.complete(id, dto.completedBy);
  }

  @Patch(':id/cancel')
  @ApiOkResponse({ type: TaskResponse })
  @ApiNotFoundResponse({ description: 'Task not found' })
  @ApiConflictResponse({ description: 'Task is COMPLETED or CANCELLED' })
  cancel(@Param('id', uuid) id: string): Promise<Task> {
    return this.tasks.cancel(id);
  }
}
