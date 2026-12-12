import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  createDocumentBody,
  createFolderBody,
  deleteVersionQuery,
  documentListQuery,
  reviewBody,
  searchQuery,
  submitBody,
  updateDocumentBody,
  updateFolderBody,
  versionBody,
  type CreateDocumentBody,
  type CreateFolderBody,
  type DeleteVersionQuery,
  type DocumentListQuery,
  type ReviewBody,
  type SearchQuery,
  type SubmitBody,
  type UpdateDocumentBody,
  type UpdateFolderBody,
  type VersionBody,
} from './knowledge.schemas.js';
import { KnowledgeService } from './knowledge.service.js';

/** Knowledge base (task 3.13). The guards are the coarse gate; the service checks each record's own scope. */
@Controller('knowledge')
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get('folders')
  @RequireAnyScope('knowledge.read')
  listFolders(@CurrentActor() actor: Actor) {
    return this.knowledge.listFolders(actor);
  }

  @Post('folders')
  @RequireAnyScope('knowledge.manage')
  createFolder(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createFolderBody)) body: CreateFolderBody,
  ) {
    return this.knowledge.createFolder(actor, body);
  }

  @Patch('folders/:id')
  @RequireAnyScope('knowledge.manage')
  renameFolder(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateFolderBody)) body: UpdateFolderBody,
  ) {
    return this.knowledge.renameFolder(actor, id, body);
  }

  @Delete('folders/:id')
  @HttpCode(204)
  @RequireAnyScope('knowledge.manage')
  async deleteFolder(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(deleteVersionQuery)) q: DeleteVersionQuery,
  ): Promise<void> {
    await this.knowledge.deleteFolder(actor, id, q.expectedVersion);
  }

  @Get('documents')
  @RequireAnyScope('knowledge.read')
  listDocuments(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(documentListQuery)) q: DocumentListQuery,
  ) {
    return this.knowledge.listDocuments(actor, q);
  }

  @Post('documents')
  @RequireAnyScope('knowledge.manage')
  createDocument(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createDocumentBody)) body: CreateDocumentBody,
  ) {
    return this.knowledge.createDocument(actor, body);
  }

  @Get('documents/:id')
  @RequireAnyScope('knowledge.read')
  getDocument(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.knowledge.getDocument(actor, id);
  }

  @Patch('documents/:id')
  @RequireAnyScope('knowledge.manage')
  updateDocument(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateDocumentBody)) body: UpdateDocumentBody,
  ) {
    return this.knowledge.updateDocument(actor, id, body);
  }

  @Post('documents/:id/submit')
  @HttpCode(200)
  @RequireAnyScope('knowledge.manage')
  submit(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(submitBody)) body: SubmitBody,
  ) {
    return this.knowledge.submit(actor, id, body);
  }

  @Post('documents/:id/review')
  @HttpCode(200)
  @RequireAnyScope('knowledge.manage')
  review(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(reviewBody)) body: ReviewBody,
  ) {
    return this.knowledge.review(actor, id, body);
  }

  @Post('documents/:id/archive')
  @HttpCode(200)
  @RequireAnyScope('knowledge.manage')
  archive(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(versionBody)) body: VersionBody,
  ) {
    return this.knowledge.archive(actor, id, body);
  }

  @Post('documents/:id/revise')
  @HttpCode(200)
  @RequireAnyScope('knowledge.manage')
  revise(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(versionBody)) body: VersionBody,
  ) {
    return this.knowledge.revise(actor, id, body);
  }

  @Get('search')
  @RequireAnyScope('knowledge.read')
  search(@CurrentActor() actor: Actor, @Query(new ZodPipe(searchQuery)) q: SearchQuery) {
    return this.knowledge.search(actor, q);
  }
}
