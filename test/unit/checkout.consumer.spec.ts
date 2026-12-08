import type { DomainEvent, ReservationCheckedOut } from '../../src/common/events/contracts';
import { CheckoutConsumer } from '../../src/tasks/checkout.consumer';
import type { TasksService } from '../../src/tasks/tasks.service';
import { fakeLogger } from './helpers';

const ROOM_ID = '20000000-0000-4000-8000-000000000102';
const RES_ID = '50000000-0000-4000-8000-000000000001';

function event(payload: Partial<ReservationCheckedOut> = {}): DomainEvent<ReservationCheckedOut> {
  return {
    eventId: '0b6f1c2e-1111-4a5b-9c3d-000000000001',
    eventType: 'reservation.checked_out',
    correlationId: 'corr-1',
    occurredAt: '2026-12-05T09:00:00Z',
    producer: 'reservation-service',
    version: 1,
    payload: {
      reservationId: RES_ID,
      roomId: ROOM_ID,
      roomNumber: '102',
      guestId: '30000000-0000-4000-8000-000000000001',
      nightsCount: 1,
      totalAmount: 45,
      checkedOutAt: '2026-12-05T09:00:00Z',
      ...payload,
    },
  };
}

function setup() {
  const tasks = { createFromCheckout: jest.fn().mockResolvedValue({ outcome: 'created', taskId: 't1' }) };
  const logger = fakeLogger();
  return { tasks, logger, consumer: new CheckoutConsumer(tasks as unknown as TasksService, logger) };
}

describe('CheckoutConsumer', () => {
  it('creates the task and logs with the correlation id', async () => {
    const { tasks, logger, consumer } = setup();
    const evt = event();
    await consumer.onCheckedOut(evt);
    expect(tasks.createFromCheckout).toHaveBeenCalledWith(evt);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ correlationId: 'corr-1', taskId: 't1' }),
      'Checkout cleaning task created',
    );
  });

  it('acks a duplicate', async () => {
    const { tasks, consumer } = setup();
    tasks.createFromCheckout.mockResolvedValue({ outcome: 'duplicate' });
    await expect(consumer.onCheckedOut(event())).resolves.toBeUndefined();
  });

  it.each([{ roomId: 'nope' }, { reservationId: 'nope' }])('acks a malformed event %j', async (bad) => {
    const { tasks, logger, consumer } = setup();
    await expect(consumer.onCheckedOut(event(bad))).resolves.toBeUndefined();
    expect(tasks.createFromCheckout).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('rethrows DB errors so POST /events answers 500 and the sender retries', async () => {
    const { tasks, consumer } = setup();
    tasks.createFromCheckout.mockRejectedValue(new Error('db down'));
    await expect(consumer.onCheckedOut(event())).rejects.toThrow('db down');
  });
});
