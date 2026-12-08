import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { RoutingKeys, type DomainEvent, type ReservationCheckedOut } from '../common/events/contracts';
import { CheckoutConsumer } from './checkout.consumer';
import { receiveEvent, type EventHandler, type ReceiveResult } from '../common/events/event-receiver';

/**
 * Other services POST their domain events here (reservation-service).
 * Not public under Docker Compose (Caddy has no /events route); on Render it needs X-Api-Key.
 */
@ApiExcludeController()
@Controller('events')
export class EventsController {
  private readonly handlers: Record<string, EventHandler>;

  constructor(checkout: CheckoutConsumer) {
    this.handlers = {
      [RoutingKeys.RESERVATION_CHECKED_OUT]: (evt) => checkout.onCheckedOut(evt as DomainEvent<ReservationCheckedOut>),
    };
  }

  @Post()
  @HttpCode(200)
  receive(@Body() body: unknown): Promise<ReceiveResult> {
    return receiveEvent(body, this.handlers);
  }
}
