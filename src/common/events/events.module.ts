import { RabbitMQModule } from '@golevelup/nestjs-rabbitmq';
import { DynamicModule, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { DEAD_LETTER_EXCHANGE, EVENTS_EXCHANGE } from './consumer-options';
import { AmqpEventsPublisher, DisabledEventsPublisher, EventsPublisher } from './events-publisher';

class EventsDisabledNotice implements OnApplicationBootstrap {
  onApplicationBootstrap(): void {
    new Logger('EventsModule').warn(
      'RABBITMQ_URL is not set: event consumers are NOT running and events are NOT published',
    );
  }
}

/**
 * Connects to RabbitMQ, declares the shared exchanges plus this service's DLQ (guide §8.3)
 * and provides EventsPublisher. golevelup re-asserts the topology on every reconnect.
 *
 * Without RABBITMQ_URL (tests, quick local runs) the broker is skipped: @RabbitSubscribe
 * handlers stay plain methods and EventsPublisher only logs.
 */
@Module({})
export class EventsModule {
  static forRoot(service: string): DynamicModule {
    const uri = process.env.RABBITMQ_URL;
    if (!uri) {
      return {
        module: EventsModule,
        global: true,
        providers: [EventsDisabledNotice, { provide: EventsPublisher, useClass: DisabledEventsPublisher }],
        exports: [EventsPublisher],
      };
    }
    const dlq = `${service}.dlq`;
    return {
      module: EventsModule,
      global: true,
      imports: [
        RabbitMQModule.forRoot({
          uri,
          exchanges: [
            { name: EVENTS_EXCHANGE, type: 'topic', options: { durable: true } },
            { name: DEAD_LETTER_EXCHANGE, type: 'direct', options: { durable: true } },
          ],
          queues: [{ name: dlq, exchange: DEAD_LETTER_EXCHANGE, routingKey: dlq, options: { durable: true } }],
          prefetchCount: 10,
          // compose starts us after RabbitMQ is healthy; still allow 30 s on a cold VM.
          connectionInitOptions: { wait: true, timeout: 30_000 },
        }),
      ],
      providers: [{ provide: EventsPublisher, useClass: AmqpEventsPublisher }],
      exports: [EventsPublisher, RabbitMQModule],
    };
  }
}
