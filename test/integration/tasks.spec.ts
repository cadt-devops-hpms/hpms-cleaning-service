import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, resetDb, type TestContext } from './app';

/** One field from each row of a JSON array response. */
const pluck = (body: unknown, key: string): unknown[] =>
  (body as Record<string, unknown>[]).map((row) => row[key]);

const ROOM = '20000000-0000-4000-8000-000000000102';

describe('Tasks API (integration)', () => {
  let ctx: TestContext;
  let http: App;

  beforeAll(async () => {
    ctx = await createTestApp();
    http = ctx.app.getHttpServer() as App;
  });
  beforeEach(() => resetDb(ctx));
  afterAll(() => ctx.app.close());

  const create = (body: Record<string, unknown>) => request(http).post('/tasks').send(body);
  const act = (id: string, action: string, body: Record<string, unknown> = {}) =>
    request(http).patch(`/tasks/${id}/${action}`).send(body);

  it('create, get, list ordered URGENT/HIGH first then oldest, filters', async () => {
    const low = await create({ roomId: ROOM, type: 'ROUTINE_CLEANING', priority: 'LOW' }).expect(201);
    expect(low.body).toMatchObject({ status: 'PENDING', type: 'ROUTINE_CLEANING', blocksOccupancy: false });
    const high1 = await create({ roomId: ROOM, type: 'ROUTINE_CLEANING', priority: 'HIGH' }).expect(201);
    const urgent = await create({ roomId: randomUUID(), type: 'ROUTINE_CLEANING', priority: 'URGENT' }).expect(201);
    const high2 = await create({ roomId: ROOM, type: 'ROUTINE_CLEANING', priority: 'HIGH' }).expect(201);
    const medium = await create({ roomId: ROOM, type: 'ROUTINE_CLEANING' }).expect(201);
    expect(medium.body.priority).toBe('MEDIUM');

    const all = await request(http).get('/tasks').expect(200);
    expect(pluck(all.body, 'id')).toEqual([
      urgent.body.id,
      high1.body.id,
      high2.body.id,
      medium.body.id,
      low.body.id,
    ]);

    const byRoom = await request(http).get(`/tasks?roomId=${ROOM}&priority=HIGH`).expect(200);
    expect(pluck(byRoom.body, 'id')).toEqual([high1.body.id, high2.body.id]);
    const pending = await request(http).get('/tasks?status=PENDING&type=ROUTINE_CLEANING').expect(200);
    expect(pending.body).toHaveLength(5);
    const limited = await request(http).get('/tasks?limit=2').expect(200);
    expect(limited.body).toHaveLength(2);

    await request(http).get(`/tasks/${low.body.id}`).expect(200);
    await request(http).get(`/tasks/${randomUUID()}`).expect(404);
    await request(http).get('/tasks/nope').expect(400);
    await request(http).get('/tasks?status=NOPE').expect(400);
    expect(ctx.events.published).toHaveLength(0); // cleaning tasks publish nothing on create
  });

  it('validation: no manual CHECKOUT_CLEANING, blocksOccupancy only on MAINTENANCE', async () => {
    await create({ roomId: ROOM, type: 'CHECKOUT_CLEANING' }).expect(400);
    await create({ roomId: ROOM, type: 'ROUTINE_CLEANING', blocksOccupancy: true }).expect(400);
    await create({ roomId: 'nope', type: 'MAINTENANCE' }).expect(400);
    await create({ roomId: ROOM, type: 'MAINTENANCE', priority: 'NOW' }).expect(400);
    await create({ roomId: ROOM, type: 'MAINTENANCE', status: 'COMPLETED' }).expect(400); // not whitelisted
  });

  it('cleaning lifecycle: assign -> start -> complete publishes cleaning.task.completed', async () => {
    const t = await create({ roomId: ROOM, roomNumber: '102', type: 'ROUTINE_CLEANING' }).expect(201);
    const id = t.body.id as string;

    await act(id, 'assign', { assignedStaffName: 'Srey Pov' }).expect(200);
    const started = await act(id, 'start').expect(200);
    expect(started.body.status).toBe('IN_PROGRESS');
    expect(started.body.startedAt).toEqual(expect.any(String));
    await act(id, 'start').expect(409);

    const done = await act(id, 'complete').set('x-request-id', 'clean-req-1').expect(200);
    expect(done.body).toMatchObject({ status: 'COMPLETED', assignedStaffName: 'Srey Pov' });

    expect(ctx.events.published).toHaveLength(1);
    expect(ctx.events.published[0]).toMatchObject({
      eventType: 'cleaning.task.completed',
      correlationId: 'clean-req-1', // the request's x-request-id travels with the event
      producer: 'cleaning-service',
      version: 1,
      payload: { taskId: id, roomId: ROOM, reservationId: null, completedBy: 'Srey Pov' },
    });

    // Nothing more can happen to a finished task.
    const again = await act(id, 'complete').expect(409);
    expect(again.body.message).toBe('Cannot complete task: it is COMPLETED');
    await act(id, 'cancel').expect(409);
    await act(id, 'assign', { assignedStaffName: 'Someone' }).expect(409);
    expect(ctx.events.published).toHaveLength(1);
  });

  it('complete straight from PENDING; completedBy overrides the assignee', async () => {
    const t = await create({ roomId: ROOM, type: 'ROUTINE_CLEANING', assignedStaffName: 'Dara' }).expect(201);
    const done = await act(t.body.id as string, 'complete', { completedBy: 'Sophea' }).expect(200);
    expect(done.body.assignedStaffName).toBe('Sophea');
    expect(ctx.events.published[0].payload).toMatchObject({ completedBy: 'Sophea' });
  });

  it('maintenance: created and resolved events', async () => {
    const t = await create({ roomId: ROOM, type: 'MAINTENANCE', blocksOccupancy: true, notes: 'AC leak' })
      .set('x-request-id', 'maint-1')
      .expect(201);
    expect(ctx.events.published).toHaveLength(1);
    expect(ctx.events.published[0]).toMatchObject({
      eventType: 'maintenance.task.created',
      correlationId: 'maint-1',
      payload: { taskId: t.body.id, roomId: ROOM, blocksOccupancy: true },
    });

    await act(t.body.id as string, 'complete').expect(200);
    expect(ctx.events.published).toHaveLength(2);
    expect(ctx.events.published[1]).toMatchObject({
      eventType: 'maintenance.task.resolved',
      payload: { taskId: t.body.id, roomId: ROOM, resolvedAt: expect.any(String) },
    });
  });

  it('cancel from PENDING or IN_PROGRESS; unknown ids 404', async () => {
    const a = await create({ roomId: ROOM, type: 'ROUTINE_CLEANING' }).expect(201);
    const cancelled = await act(a.body.id as string, 'cancel').expect(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    await act(a.body.id as string, 'start').expect(409);

    const b = await create({ roomId: ROOM, type: 'ROUTINE_CLEANING' }).expect(201);
    await act(b.body.id as string, 'start').expect(200);
    await act(b.body.id as string, 'cancel').expect(200);

    await act(randomUUID(), 'complete').expect(404);
    await act(randomUUID(), 'assign', { assignedStaffName: 'Dara' }).expect(404);
    await act(b.body.id as string, 'assign', {}).expect(400);
    expect(ctx.events.published).toHaveLength(0);
  });

  it('two concurrent completes: one 200, one 409, one event', async () => {
    const t = await create({ roomId: ROOM, type: 'ROUTINE_CLEANING' }).expect(201);
    const results = await Promise.all([act(t.body.id as string, 'complete'), act(t.body.id as string, 'complete')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(ctx.events.published).toHaveLength(1);
  });

  it('errors carry the correlation id; /health and /metrics answer', async () => {
    const res = await request(http).get(`/tasks/${randomUUID()}`).set('x-request-id', 'task-test-1').expect(404);
    expect(res.body).toMatchObject({ statusCode: 404, correlationId: 'task-test-1' });
    const health = await request(http).get('/health').expect(200);
    expect(health.body.info.database.status).toBe('up');
    const metrics = await request(http).get('/metrics').expect(200);
    expect(metrics.text).toMatch(/http_requests_total\{method="GET",route="\/tasks\/:id",status_code="404"\}/);
  });
});
