import { Module } from '@nestjs/common';
import { AuditController } from './audit.controller.js';
import { AuditService } from './audit.service.js';

/** Read side of the append-only audit log (task 1.9 writes it; this module only reads). */
@Module({ controllers: [AuditController], providers: [AuditService] })
export class AuditModule {}
