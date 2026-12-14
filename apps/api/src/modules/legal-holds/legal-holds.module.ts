import { Module } from '@nestjs/common';
import { LegalHoldsController } from './legal-holds.controller.js';
import { LegalHoldsService } from './legal-holds.service.js';

@Module({ controllers: [LegalHoldsController], providers: [LegalHoldsService] })
export class LegalHoldsModule {}
