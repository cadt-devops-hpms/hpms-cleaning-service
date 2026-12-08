import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { DomainEvent, ReservationCheckedOut } from '../../src/common/events/contracts';
import { createTestApp, resetDb, type TestContext } from './app';

const ROOM = '20000000-0000-4000-8000-000000000102';

describe('Check-out consumer (integration)', () => {
  let ctx: TestContext;
  let http: App;

  beforeAll(async () => {
    ctx = await createTestApp();
    http = ctx.app.getHttpServer() as App;
  });
  beforeEach(() => resetDb(ctx));
  afterAll(() => ctx.app.close());

  function checkedOut(reservationId = randomUUID()): DomainEvent<ReservationCheckedOut> {
    return {
      eventId: randomUUID(),
      eventType: 'reservation.checked_out',
      correlationId: randomUUID(),
      occurredAt: new Date().toISOString(),
      producer: 'reservation-service',
      version: 1,
      payload: {
        reservationId,
        roomId: ROOM,
        roomNumber: '102',
        guestId: randomUUID(),
        nightsCount: 1,
        totalAmount: 45,
        checkedOutAt: new Date().toISOString(),
      },
    };
  }

  it('a check-out event creates exactly one HIGH CHECKOUT_CLEANING task', async () => {
    const evt = checkedOut();
    await ctx.consumer.onCheckedOut(evt);

    const tasks = await ctx.prisma.task.findMany();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      roomId: ROOM,
      roomNumber: '102',
      reservationId: evt.payload.reservationId,
      type: 'CHECKOUT_CLEANING',
      priority: 'HIGH',
      status: 'PENDING',
      triggeredByEventId: evt.eventId,
      notes: 'Checkout cleaning for room 102',
    });
  });

  it('the same event twice still gives one task', async () => {
    const evt = checkedOut();
    await ctx.consumer.onCheckedOut(evt);
    await ctx.consumer.onCheckedOut(evt);
    expect(await ctx.prisma.task.count()).toBe(1);
  });

  it('concurrent redeliveries still give one task', async () => {
    const evt = checkedOut();
    await Promise.all(Array.from({ length: 5 }, () => ctx.consumer.onCheckedOut(evt)));
    expect(await ctx.prisma.task.count()).toBe(1);
  });

  it('demo flow: the auto task shows up in GET /tasks and completing it publishes for the room', async () => {
    const evt = checkedOut();
    await ctx.consumer.onCheckedOut(evt);

    const list = await request(http).get('/tasks?status=PENDING').expect(200);
    expect(list.body).toHaveLength(1);
    const id = (list.body as { id: string }[])[0].id;

    await request(http).patch(`/tasks/${id}/complete`).send({ completedBy: 'Srey Pov' }).expect(200);
    expect(ctx.events.published).toHaveLength(1);
    expect(ctx.events.published[0]).toMatchObject({
      eventType: 'cleaning.task.completed',
      payload: { taskId: id, roomId: ROOM, reservationId: evt.payload.reservationId, completedBy: 'Srey Pov' },
    });
  });

  it('a malformed event is acked and creates nothing', async () => {
    const evt = checkedOut();
    evt.payload.roomId = 'not-a-uuid';
    await expect(ctx.consumer.onCheckedOut(evt)).resolves.toBeUndefined();
    expect(await ctx.prisma.task.count()).toBe(0);
  });

  it('POST /events (how reservation-service delivers check-out) creates the task', async () => {
    const evt = checkedOut();
    const res = await request(http).post('/events').send(evt).expect(200);
    expect(res.body).toEqual({ eventId: evt.eventId, eventType: 'reservation.checked_out', handled: true });
    expect(await ctx.prisma.task.count({ where: { triggeredByEventId: evt.eventId } })).toBe(1);
  });
});
