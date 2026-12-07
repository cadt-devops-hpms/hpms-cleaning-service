import { RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import { Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { consumerQueueOptions, EVENTS_EXCHANGE } from '../common/events/consumer-options';
import { RoutingKeys, type DomainEvent, type ReservationCheckedOut } from '../common/events/contracts';
import { TasksService } from './tasks.service';

export const SERVICE = 'cleaning-service';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** Guide §7.3: a guest checks out -> a HIGH CHECKOUT_CLEANING task, nobody creates it by hand. */
@Injectable()
export class CheckoutConsumer {
  constructor(
    private readonly tasks: TasksService,
    @InjectPinoLogger(CheckoutConsumer.name) private readonly logger: PinoLogger,
  ) {}

  @RabbitSubscribe({
    exchange: EVENTS_EXCHANGE,
    routingKey: [RoutingKeys.RESERVATION_CHECKED_OUT],
    queue: `${SERVICE}.q`,
    ...consumerQueueOptions(SERVICE),
  })
  async onCheckedOut(evt: DomainEvent<ReservationCheckedOut>): Promise<void> {
    const ctx = { correlationId: evt?.correlationId, eventId: evt?.eventId, eventType: evt?.eventType };
    const p = evt?.payload;
    if (
      !isUuid(evt?.eventId) ||
      !isUuid(p?.roomId) ||
      (p.reservationId != null && !isUuid(p.reservationId))
    ) {
      // A retry can't fix a malformed message: ack it and leave a trace.
      this.logger.warn(ctx, 'Malformed check-out event ignored');
      return;
    }

    const result = await this.tasks.createFromCheckout(evt); // DB errors throw -> retry -> DLQ
    if (result.outcome === 'created') {
      this.logger.info({ ...ctx, taskId: result.taskId, roomId: p.roomId }, 'Checkout cleaning task created');
    } else {
      this.logger.info({ ...ctx, roomId: p.roomId }, 'Duplicate check-out event ignored');
    }
  }
}
