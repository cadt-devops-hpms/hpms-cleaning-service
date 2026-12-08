import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ClsService } from 'nestjs-cls';
import { Logger } from 'nestjs-pino';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/app-setup';
import type { DomainEvent, RoutingKey } from '../../src/common/events/contracts';
import { buildEvent, EventsPublisher } from '../../src/common/events/events-publisher';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CheckoutConsumer } from '../../src/tasks/checkout.consumer';

/** Records events instead of sending them; uses the real CLS request context for correlationId. */
export class RecordingPublisher extends EventsPublisher {
  readonly published: DomainEvent<unknown>[] = [];

  constructor(private readonly cls: ClsService) {
    super();
  }

  publish<T>(eventType: RoutingKey, payload: T): Promise<DomainEvent<T>> {
    const evt = buildEvent(eventType, payload, (this.cls.isActive() && this.cls.getId()) || undefined);
    this.published.push(evt);
    return Promise.resolve(evt);
  }
}

export interface TestContext {
  app: INestApplication;
  prisma: PrismaService;
  consumer: CheckoutConsumer;
  events: RecordingPublisher;
}

export async function createTestApp(): Promise<TestContext> {
  delete process.env.ROOM_SERVICE_URL; // never send events to a real service from tests
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(EventsPublisher)
    .useFactory({ factory: (cls: ClsService) => new RecordingPublisher(cls), inject: [ClsService] })
    .compile();
  const app = moduleRef.createNestApplication({ bufferLogs: true });
  app.useLogger(app.get(Logger));
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  await assertTestDatabase(prisma);
  return {
    app,
    prisma,
    consumer: app.get(CheckoutConsumer),
    events: app.get<RecordingPublisher>(EventsPublisher),
  };
}

export async function resetDb(ctx: TestContext): Promise<void> {
  await ctx.prisma.$executeRawUnsafe('TRUNCATE TABLE "Task" RESTART IDENTITY CASCADE');
  ctx.events.published.length = 0;
}

/** Refuses to truncate anything but the configured test database. */
export async function assertTestDatabase(prisma: PrismaService): Promise<void> {
  const [{ db }] = await prisma.$queryRawUnsafe<{ db: string }[]>('SELECT current_database() AS db');
  const expected = process.env.TEST_DATABASE_URL
    ? new URL(process.env.TEST_DATABASE_URL).pathname.slice(1)
    : undefined;
  if (expected && db !== expected) {
    throw new Error(`Integration tests connected to "${db}", expected "${expected}"`);
  }
}
