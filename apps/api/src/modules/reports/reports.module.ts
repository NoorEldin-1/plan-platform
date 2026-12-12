import { Module } from '@nestjs/common';
import { FILES_RUNTIME, loadFilesRuntime } from '../files/index.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

/**
 * Reports and exports (task 3.12). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). Export
 * files live in the same object store as attachments (`S3_*` settings); without one, exporting answers 503 while the
 * interactive page keeps working.
 */
@Module({
  controllers: [ReportsController],
  providers: [{ provide: FILES_RUNTIME, useFactory: () => loadFilesRuntime() }, ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
