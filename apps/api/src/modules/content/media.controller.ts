import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  assetListQuery,
  createAssetBody,
  updateAssetBody,
  type AssetListQuery,
  type CreateAssetBody,
  type UpdateAssetBody,
} from './content.schemas.js';
import { MediaService } from './media.service.js';

/** The media library of the Studio (task 3.2). Files are uploaded through `/files` with resource type `media_asset`. */
@Controller('content/media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Get()
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(assetListQuery)) q: AssetListQuery) {
    return this.media.list(actor, q);
  }

  @Post()
  @RequireAnyScope('social.create_content')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createAssetBody)) body: CreateAssetBody) {
    return this.media.create(actor, body);
  }

  @Get(':id')
  @RequireAnyScope('social.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.media.get(actor, id);
  }

  @Patch(':id')
  @RequireAnyScope('social.create_content')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateAssetBody)) body: UpdateAssetBody,
  ) {
    return this.media.update(actor, id, body);
  }
}
