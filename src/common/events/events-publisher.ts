import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { randomUUID } from 'node:crypto';
import { RoutingKeys, type DomainEvent, type RoutingKey } from './contracts';
import { EventDelivery, type Subscriber } from './event-delivery';

/** Who reacts to cleaning-service's events: POST <url>/events (event-delivery.ts). */
export const SUBSCRIBERS: Subscriber[] = [
  {
    name: 'room-service',
    urlEnv: 'ROOM_SERVICE_URL',
    eventTypes: [
      RoutingKeys.CLEANING_TASK_COMPLETED,
      RoutingKeys.MAINTENANCE_TASK_CREATED,
      RoutingKeys.MAINTENANCE_TASK_RESOLVED,
    ],
  },
];

/** Builds the envelope (guide §8.1). The correlation id is the current request's x-request-id. */
export function buildEvent<T>(eventType: RoutingKey, payload: T, correlationId?: string): DomainEvent<T> {
  return {
    eventId: randomUUID(),
    eventType,
    correlationId: correlationId ?? randomUUID(),
    occurredAt: new Date().toISOString(),
    producer: process.env.SERVICE_NAME ?? 'cleaning-service',
    version: 1,
    payload,
  };
}

/** Inject this; tests replace it with a recording fake. */
export abstract class EventsPublisher {
  abstract publish<T>(eventType: RoutingKey, payload: T): Promise<DomainEvent<T>>;
}

/** Hands the event to EventDelivery and returns at once: delivery and retries run in the background. */
@Injectable()
export class HttpEventsPublisher extends EventsPublisher {
  private readonly delivery = new EventDelivery(SUBSCRIBERS);

  constructor(private readonly cls: ClsService) {
    super();
  }

  publish<T>(eventType: RoutingKey, payload: T): Promise<DomainEvent<T>> {
    const correlationId = (this.cls.isActive() && this.cls.getId()) || undefined;
    const evt = buildEvent(eventType, payload, correlationId);
    void this.delivery.dispatch(evt);
    return Promise.resolve(evt);
  }
}
