import { Module } from '@nestjs/common';
import type { Request } from 'express';
import { ClsModule } from 'nestjs-cls';
import { LoggerModule } from 'nestjs-pino';
import { CORRELATION_HEADER } from './common/correlation/correlation-id.middleware';
import { EventsModule } from './common/events/events.module';
import { HealthModule } from './common/health/health.module';
import { loggerConfig } from './common/logging/logger.config';
import { MetricsModule } from './common/metrics/metrics';
import { PrismaModule } from './common/prisma/prisma.module';
import { SERVICE } from './tasks/checkout.consumer';
import { TasksModule } from './tasks/tasks.module';

@Module({
  imports: [
    LoggerModule.forRoot(loggerConfig()),
    // Request context: lets EventsPublisher stamp events with the request's x-request-id.
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        generateId: true,
        idGenerator: (req: Request) => req.headers[CORRELATION_HEADER] as string,
      },
    }),
    PrismaModule,
    HealthModule,
    MetricsModule,
    EventsModule.forRoot(SERVICE),
    TasksModule,
  ],
})
export class AppModule {}
