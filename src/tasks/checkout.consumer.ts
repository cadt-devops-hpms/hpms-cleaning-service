import { Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { DomainEvent, ReservationCheckedOut } from '../common/events/contracts';
import { TasksService } from './tasks.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** Guide §7.3: a guest checks out -> a HIGH CHECKOUT_CLEANING task, nobody creates it by hand. */
@Injectable()
export class CheckoutConsumer {
  constructor(
    private readonly tasks: TasksService,
    @InjectPinoLogger(CheckoutConsumer.name) private readonly logger: PinoLogger,
  ) {}

  async onCheckedOut(evt: DomainEvent<ReservationCheckedOut>): Promise<void> {
    const ctx = { correlationId: evt?.correlationId, eventId: evt?.eventId, eventType: evt?.eventType };
    const p = evt?.payload;
    if (
      !isUuid(evt?.eventId) ||
      !isUuid(p?.roomId) ||
      (p.reservationId != null && !isUuid(p.reservationId))
    ) {
      // A retry can't fix a malformed event: answer 200 and leave a trace.
      this.logger.warn(ctx, 'Malformed check-out event ignored');
      return;
    }

    const result = await this.tasks.createFromCheckout(evt); // DB errors throw -> 500 -> sender retries
    if (result.outcome === 'created') {
      this.logger.info({ ...ctx, taskId: result.taskId, roomId: p.roomId }, 'Checkout cleaning task created');
    } else {
      this.logger.info({ ...ctx, roomId: p.roomId }, 'Duplicate check-out event ignored');
    }
  }
}
