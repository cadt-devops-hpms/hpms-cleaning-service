import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { Injectable, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { randomUUID } from 'node:crypto';
import { EVENTS_EXCHANGE } from './consumer-options';
import type { DomainEvent, RoutingKey } from './contracts';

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

/** Inject this; EventsModule picks the implementation. */
export abstract class EventsPublisher {
  abstract publish<T>(eventType: RoutingKey, payload: T): Promise<DomainEvent<T>>;
}

@Injectable()
export class AmqpEventsPublisher extends EventsPublisher {
  constructor(
    private readonly amqp: AmqpConnection,
    private readonly cls: ClsService,
  ) {
    super();
  }

  async publish<T>(eventType: RoutingKey, payload: T): Promise<DomainEvent<T>> {
    const correlationId = (this.cls.isActive() && this.cls.getId()) || undefined;
    const evt = buildEvent(eventType, payload, correlationId);
    await this.amqp.publish(EVENTS_EXCHANGE, eventType, evt, {
      persistent: true,
      messageId: evt.eventId,
      contentType: 'application/json',
    });
    return evt;
  }
}

/** Used when RABBITMQ_URL is unset: logs instead of publishing, so nothing silently pretends to work. */
@Injectable()
export class DisabledEventsPublisher extends EventsPublisher {
  private readonly logger = new Logger('EventsPublisher');

  constructor(private readonly cls: ClsService) {
    super();
  }

  publish<T>(eventType: RoutingKey, payload: T): Promise<DomainEvent<T>> {
    const correlationId = (this.cls.isActive() && this.cls.getId()) || undefined;
    const evt = buildEvent(eventType, payload, correlationId);
    this.logger.warn({ eventType, eventId: evt.eventId, correlationId }, 'RabbitMQ disabled: event NOT published');
    return Promise.resolve(evt);
  }
}
