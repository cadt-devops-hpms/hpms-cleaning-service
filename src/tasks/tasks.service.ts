import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Task, TaskPriority, TaskStatus, TaskType } from '@prisma/client';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import {
  RoutingKeys,
  type CleaningTaskCompleted,
  type DomainEvent,
  type MaintenanceTaskCreated,
  type MaintenanceTaskResolved,
  type ReservationCheckedOut,
} from '../common/events/contracts';
import { EventsPublisher } from '../common/events/events-publisher';
import { isPrismaError, UNIQUE_VIOLATION } from '../common/prisma/prisma-errors';
import { PrismaService } from '../common/prisma/prisma.service';
import { CreateTaskDto, ListTasksQuery } from './dto/task.dto';
import { ALLOWED_FROM, TaskAction } from './task-lifecycle';

export type CheckoutTaskResult = { outcome: 'created'; taskId: string } | { outcome: 'duplicate' };

@Injectable()
export class TasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsPublisher,
    @InjectPinoLogger(TasksService.name) private readonly logger: PinoLogger,
  ) {}

  /** POST /tasks: a manual ROUTINE_CLEANING or MAINTENANCE task. */
  async create(dto: CreateTaskDto): Promise<Task> {
    if (dto.blocksOccupancy && dto.type !== TaskType.MAINTENANCE) {
      throw new BadRequestException('blocksOccupancy is only allowed on MAINTENANCE tasks');
    }
    const task = await this.prisma.task.create({
      data: {
        roomId: dto.roomId,
        roomNumber: dto.roomNumber,
        type: dto.type,
        priority: dto.priority,
        blocksOccupancy: dto.blocksOccupancy ?? false,
        assignedStaffName: dto.assignedStaffName,
        notes: dto.notes,
      },
    });
    this.logger.info({ taskId: task.id, roomId: task.roomId, type: task.type }, 'Task created');

    if (task.type === TaskType.MAINTENANCE) {
      // room-service takes the room OUT_OF_SERVICE when blocksOccupancy is true (guide §5.2).
      await this.events.publish<MaintenanceTaskCreated>(RoutingKeys.MAINTENANCE_TASK_CREATED, {
        taskId: task.id,
        roomId: task.roomId,
        blocksOccupancy: task.blocksOccupancy,
      });
    }
    return task;
  }

  /** URGENT / HIGH first, then oldest first. Postgres sorts the enum in declaration order. */
  list(query: ListTasksQuery): Promise<Task[]> {
    return this.prisma.task.findMany({
      where: { status: query.status, type: query.type, priority: query.priority, roomId: query.roomId },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: query.limit,
    });
  }

  async findOne(id: string): Promise<Task> {
    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task) throw new NotFoundException(`Task ${id} not found`);
    return task;
  }

  assign(id: string, assignedStaffName: string): Promise<Task> {
    return this.transition(id, 'assign', { assignedStaffName });
  }

  start(id: string): Promise<Task> {
    return this.transition(id, 'start', { status: TaskStatus.IN_PROGRESS, startedAt: new Date() });
  }

  cancel(id: string): Promise<Task> {
    return this.transition(id, 'cancel', { status: TaskStatus.CANCELLED });
  }

  /** Guide §7.4: completing publishes cleaning.task.completed or maintenance.task.resolved. */
  async complete(id: string, completedBy?: string): Promise<Task> {
    const done = await this.transition(id, 'complete', {
      status: TaskStatus.COMPLETED,
      completedAt: new Date(),
      ...(completedBy && { assignedStaffName: completedBy }),
    });
    const completedAt = (done.completedAt ?? new Date()).toISOString();

    if (done.type === TaskType.MAINTENANCE) {
      await this.events.publish<MaintenanceTaskResolved>(RoutingKeys.MAINTENANCE_TASK_RESOLVED, {
        taskId: done.id,
        roomId: done.roomId,
        resolvedAt: completedAt,
      });
    } else {
      await this.events.publish<CleaningTaskCompleted>(RoutingKeys.CLEANING_TASK_COMPLETED, {
        taskId: done.id,
        roomId: done.roomId,
        reservationId: done.reservationId,
        completedBy: done.assignedStaffName,
        completedAt,
      });
    }
    return done;
  }

  /**
   * Guide §7.3: one HIGH CHECKOUT_CLEANING task per check-out event.
   * triggeredByEventId is unique, so a redelivered event can never create a second task.
   */
  async createFromCheckout(evt: DomainEvent<ReservationCheckedOut>): Promise<CheckoutTaskResult> {
    const p = evt.payload;
    try {
      const task = await this.prisma.task.create({
        data: {
          roomId: p.roomId,
          roomNumber: p.roomNumber ?? null,
          reservationId: p.reservationId ?? null,
          type: TaskType.CHECKOUT_CLEANING,
          priority: TaskPriority.HIGH,
          triggeredByEventId: evt.eventId,
          notes: `Checkout cleaning for room ${p.roomNumber ?? p.roomId}`,
        },
      });
      return { outcome: 'created', taskId: task.id };
    } catch (err) {
      if (isPrismaError(err, UNIQUE_VIOLATION)) return { outcome: 'duplicate' };
      throw err;
    }
  }

  /**
   * One conditional UPDATE: the status check and the change can't be split by a
   * concurrent request, so e.g. two "complete" clicks publish one event, not two.
   */
  private async transition(id: string, action: TaskAction, data: Prisma.TaskUpdateManyMutationInput): Promise<Task> {
    const { count } = await this.prisma.task.updateMany({
      where: { id, status: { in: [...ALLOWED_FROM[action]] } },
      data,
    });
    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task) throw new NotFoundException(`Task ${id} not found`);
    if (count === 0) throw new ConflictException(`Cannot ${action} task: it is ${task.status}`);
    this.logger.info({ taskId: id, action, status: task.status, roomId: task.roomId }, 'Task updated');
    return task;
  }
}
