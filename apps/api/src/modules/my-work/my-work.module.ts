import { Module } from '@nestjs/common';
import { MyWorkController } from './my-work.controller.js';
import { MyWorkService } from './my-work.service.js';

/** Task 2.12 read side of "My workspace". Requires the global `DatabaseModule` and `AuthModule`. */
@Module({ controllers: [MyWorkController], providers: [MyWorkService] })
export class MyWorkModule {}
