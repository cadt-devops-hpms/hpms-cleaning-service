import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Task } from '@prisma/client';
import type { PrismaService } from '../../src/common/prisma/prisma.service';
import { TasksService } from '../../src/tasks/tasks.service';
import { fakeLogger, prismaError } from './helpers';

const TASK_ID = '40000000-0000-4000-8000-000000000001';
const ROOM_ID = '20000000-0000-4000-8000-000000000102';
const RES_ID = '50000000-0000-4000-8000-000000000001';
const EVENT_ID = '0b6f1c2e-1111-4a5b-9c3d-000000000001';

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: TASK_ID,
    roomId: ROOM_ID,
    roomNumber: '102',
    reservationId: RES_ID,
    type: 'CHECKOUT_CLEANING',
    priority: 'HIGH',
    status: 'PENDING',
    blocksOccupancy: false,
    assignedStaffName: null,
    notes: null,
    triggeredByEventId: null,
    startedAt: null,
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function setup() {
  const prisma = {
    task: { create: jest.fn(), updateMany: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
  };
  const events = { publish: jest.fn().mockResolvedValue({}) };
  const service = new TasksService(
    prisma as unknown as PrismaService,
    events,
    fakeLogger(),
  );
  return { prisma, events, service };
}

describe('TasksService.complete', () => {
  it('a cleaning task publishes cleaning.task.completed', async () => {
    const { prisma, events, service } = setup();
    const completedAt = new Date('2026-12-05T10:00:00Z');
    prisma.task.updateMany.mockResolvedValue({ count: 1 });
    prisma.task.findUnique.mockResolvedValue(
      task({ status: 'COMPLETED', completedAt, assignedStaffName: 'Srey Pov' }),
    );

    await service.complete(TASK_ID, 'Srey Pov');

    expect(prisma.task.updateMany).toHaveBeenCalledWith({
      where: { id: TASK_ID, status: { in: ['PENDING', 'IN_PROGRESS'] } },
      data: expect.objectContaining({ status: 'COMPLETED', assignedStaffName: 'Srey Pov' }),
    });
    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('cleaning.task.completed', {
      taskId: TASK_ID,
      roomId: ROOM_ID,
      reservationId: RES_ID,
      completedBy: 'Srey Pov',
      completedAt: completedAt.toISOString(),
    });
  });

  it('a maintenance task publishes maintenance.task.resolved', async () => {
    const { prisma, events, service } = setup();
    const completedAt = new Date('2026-12-05T11:00:00Z');
    prisma.task.updateMany.mockResolvedValue({ count: 1 });
    prisma.task.findUnique.mockResolvedValue(
      task({ type: 'MAINTENANCE', reservationId: null, status: 'COMPLETED', completedAt }),
    );

    await service.complete(TASK_ID);

    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith('maintenance.task.resolved', {
      taskId: TASK_ID,
      roomId: ROOM_ID,
      resolvedAt: completedAt.toISOString(),
    });
  });

  it('409 and no event when the task is already finished', async () => {
    const { prisma, events, service } = setup();
    prisma.task.updateMany.mockResolvedValue({ count: 0 });
    prisma.task.findUnique.mockResolvedValue(task({ status: 'COMPLETED' }));

    const err = await service.complete(TASK_ID).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as Error).message).toBe('Cannot complete task: it is COMPLETED');
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('404 for an unknown task', async () => {
    const { prisma, events, service } = setup();
    prisma.task.updateMany.mockResolvedValue({ count: 0 });
    prisma.task.findUnique.mockResolvedValue(null);
    await expect(service.complete(TASK_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(events.publish).not.toHaveBeenCalled();
  });
});

describe('TasksService lifecycle', () => {
  it('start only from PENDING and sets startedAt', async () => {
    const { prisma, service } = setup();
    prisma.task.updateMany.mockResolvedValue({ count: 1 });
    prisma.task.findUnique.mockResolvedValue(task({ status: 'IN_PROGRESS' }));
    await service.start(TASK_ID);
    expect(prisma.task.updateMany).toHaveBeenCalledWith({
      where: { id: TASK_ID, status: { in: ['PENDING'] } },
      data: { status: 'IN_PROGRESS', startedAt: expect.any(Date) },
    });
  });

  it.each([
    ['start', 'IN_PROGRESS'],
    ['cancel', 'CANCELLED'],
    ['assign', 'COMPLETED'],
  ] as const)('%s on a %s task is 409', async (action, status) => {
    const { prisma, service } = setup();
    prisma.task.updateMany.mockResolvedValue({ count: 0 });
    prisma.task.findUnique.mockResolvedValue(task({ status }));
    const call = action === 'assign' ? service.assign(TASK_ID, 'Dara') : service[action](TASK_ID);
    await expect(call).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('TasksService.create', () => {
  it('MAINTENANCE publishes maintenance.task.created with blocksOccupancy', async () => {
    const { prisma, events, service } = setup();
    prisma.task.create.mockResolvedValue(task({ type: 'MAINTENANCE', blocksOccupancy: true }));
    await service.create({ roomId: ROOM_ID, type: 'MAINTENANCE', blocksOccupancy: true });
    expect(events.publish).toHaveBeenCalledWith('maintenance.task.created', {
      taskId: TASK_ID,
      roomId: ROOM_ID,
      blocksOccupancy: true,
    });
  });

  it('ROUTINE_CLEANING publishes nothing', async () => {
    const { prisma, events, service } = setup();
    prisma.task.create.mockResolvedValue(task({ type: 'ROUTINE_CLEANING' }));
    await service.create({ roomId: ROOM_ID, type: 'ROUTINE_CLEANING' });
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('blocksOccupancy on a cleaning task is 400', async () => {
    const { prisma, service } = setup();
    await expect(
      service.create({ roomId: ROOM_ID, type: 'ROUTINE_CLEANING', blocksOccupancy: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.task.create).not.toHaveBeenCalled();
  });
});

describe('TasksService.createFromCheckout', () => {
  const evt = {
    eventId: EVENT_ID,
    eventType: 'reservation.checked_out',
    correlationId: 'c1',
    occurredAt: '2026-12-05T09:00:00Z',
    producer: 'reservation-service',
    version: 1 as const,
    payload: {
      reservationId: RES_ID,
      roomId: ROOM_ID,
      roomNumber: '102',
      guestId: 'g',
      nightsCount: 1,
      totalAmount: 45,
      checkedOutAt: '2026-12-05T09:00:00Z',
    },
  };

  it('creates exactly one HIGH CHECKOUT_CLEANING task keyed by eventId', async () => {
    const { prisma, service } = setup();
    prisma.task.create.mockResolvedValue(task());
    await expect(service.createFromCheckout(evt)).resolves.toEqual({ outcome: 'created', taskId: TASK_ID });
    expect(prisma.task.create).toHaveBeenCalledTimes(1);
    expect(prisma.task.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        roomId: ROOM_ID,
        roomNumber: '102',
        reservationId: RES_ID,
        type: 'CHECKOUT_CLEANING',
        priority: 'HIGH',
        triggeredByEventId: EVENT_ID,
      }),
    });
  });

  it("returns 'duplicate' on the unique violation", async () => {
    const { prisma, service } = setup();
    prisma.task.create.mockRejectedValue(prismaError('P2002'));
    await expect(service.createFromCheckout(evt)).resolves.toEqual({ outcome: 'duplicate' });
  });

  it('rethrows other errors so the message is retried', async () => {
    const { prisma, service } = setup();
    prisma.task.create.mockRejectedValue(new Error('db down'));
    await expect(service.createFromCheckout(evt)).rejects.toThrow('db down');
  });
});
