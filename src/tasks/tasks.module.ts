import { Module } from '@nestjs/common';
import { CheckoutConsumer } from './checkout.consumer';
import { EventsController } from './events.controller';
import { TasksController } from './tasks.controller';
import { TasksService } from './tasks.service';

@Module({
  controllers: [TasksController, EventsController],
  providers: [TasksService, CheckoutConsumer],
})
export class TasksModule {}
