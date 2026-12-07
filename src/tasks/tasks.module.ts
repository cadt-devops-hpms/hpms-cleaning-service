import { Module } from '@nestjs/common';
import { CheckoutConsumer } from './checkout.consumer';
import { TasksController } from './tasks.controller';
import { TasksService } from './tasks.service';

@Module({
  controllers: [TasksController],
  providers: [TasksService, CheckoutConsumer],
})
export class TasksModule {}
