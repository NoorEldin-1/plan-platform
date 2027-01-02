import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  completeUploadInput,
  listFilesQuery,
  uploadIntentInput,
  type CompleteUploadInput,
  type ListFilesQuery,
  type UploadIntentInput,
} from './files.dto.js';
import { UploadBusyException } from './files.errors.js';
import { FilesService } from './files.service.js';

/**
 * `/files`. The guard is the coarse gate (the permission must be held at SOME scope); the service then checks
 * the exact scope of the file's target through its registered authorizer. Responses carrying signed URLs are
 * never cacheable. Unknown ids, other organizations' ids and invisible files are all 404.
 */
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  /** Step 1: declare the file; returns the presigned PUT (type and length signed, short-lived). */
  @Post('uploads')
  @RequireAnyScope('file.upload')
  @Header('Cache-Control', 'no-store')
  createUpload(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(uploadIntentInput)) body: UploadIntentInput,
  ) {
    return this.files.createUpload(actor, body);
  }

  @Get()
  @RequireAnyScope('file.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listFilesQuery)) q: ListFilesQuery) {
    return this.files.list(actor, q).then((items) => ({ items }));
  }

  /** Versions of a deliverable, newest first. */
  @Get('deliverables/:deliverableId/versions')
  @RequireAnyScope('file.read')
  versions(@CurrentActor() actor: Actor, @Param('deliverableId', UuidPipe) deliverableId: string) {
    return this.files.listVersions(actor, deliverableId).then((items) => ({ items }));
  }

  @Get(':id')
  @RequireAnyScope('file.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.files.get(actor, id);
  }

  /** Hides the file from everyone. For the project's owner, its managers and organization owners. */
  @Delete(':id')
  @HttpCode(204)
  @RequireAnyScope('file.delete')
  remove(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    return this.files.remove(actor, id);
  }

  /** Step 2: after the PUT. Verifies size, checksum and content type, then queues the virus scan. */
  @Post(':id/complete')
  @HttpCode(200)
  @RequireAnyScope('file.upload')
  async complete(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(completeUploadInput)) body: CompleteUploadInput,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    try {
      return await this.files.completeUpload(actor, id, body);
    } catch (e) {
      if (e instanceof UploadBusyException)
        res.setHeader('Retry-After', String(e.retryAfterSeconds));
      throw e;
    }
  }

  /** Authorizes, then returns a short-lived signed URL (`{ url, expiresAt, fileName }`). Clean files only. */
  @Get(':id/download')
  @RequireAnyScope('file.read')
  @Header('Cache-Control', 'no-store')
  download(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.files.download(actor, id);
  }
}
