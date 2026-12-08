import { Global, Module } from '@nestjs/common';
import { EventsPublisher, HttpEventsPublisher } from './events-publisher';

/** Provides EventsPublisher: events go to room-service over HTTP (POST /events). */
@Global()
@Module({
  providers: [{ provide: EventsPublisher, useClass: HttpEventsPublisher }],
  exports: [EventsPublisher],
})
export class EventsModule {}
