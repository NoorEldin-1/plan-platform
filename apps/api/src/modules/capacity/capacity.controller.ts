import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  cancelLeaveBody,
  decideLeaveBody,
  requestLeaveBody,
  createAllocationBody,
  createAssignmentBody,
  createHolidayBody,
  createLeaveBody,
  createScheduleBody,
  listAllocationsQuery,
  listAssignmentsQuery,
  listHolidaysQuery,
  listLeaveQuery,
  updateAllocationBody,
  updateScheduleBody,
  workloadQuery,
  type CancelLeaveBody,
  type DecideLeaveBody,
  type RequestLeaveBody,
  type CreateAllocationBody,
  type CreateAssignmentBody,
  type CreateHolidayBody,
  type CreateLeaveBody,
  type CreateScheduleBody,
  type ListAllocationsQuery,
  type ListAssignmentsQuery,
  type ListHolidaysQuery,
  type ListLeaveQuery,
  type UpdateAllocationBody,
  type UpdateScheduleBody,
  type WorkloadQuery,
} from './capacity.schemas.js';
import { CapacityService } from './capacity.service.js';
import { WorkloadService } from './workload.service.js';

/**
 * Capacity and workload (task 3.10). Reading needs `workload.read` (managers) or `timesheet.log` (every member sees
 * themselves); the services narrow what is visible and check `workload.manage` at the exact scope for writes.
 */
@Controller('capacity')
@RequireAnyScope('workload.read', 'workload.manage', 'timesheet.log')
export class CapacityController {
  constructor(
    private readonly capacity: CapacityService,
    private readonly workload: WorkloadService,
  ) {}

  @Get('workload')
  getWorkload(@CurrentActor() a: Actor, @Query(new ZodPipe(workloadQuery)) q: WorkloadQuery) {
    return this.workload.workload(a, q);
  }

  @Get('schedules')
  schedules(@CurrentActor() a: Actor) {
    return this.capacity.listSchedules(a);
  }
  @Post('schedules')
  createSchedule(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(createScheduleBody)) b: CreateScheduleBody,
  ) {
    return this.capacity.createSchedule(a, b);
  }
  @Patch('schedules/:id')
  updateSchedule(
    @CurrentActor() a: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateScheduleBody)) b: UpdateScheduleBody,
  ) {
    return this.capacity.updateSchedule(a, id, b);
  }
  @Delete('schedules/:id')
  @HttpCode(204)
  async deleteSchedule(@CurrentActor() a: Actor, @Param('id', UuidPipe) id: string) {
    await this.capacity.deleteSchedule(a, id);
  }

  @Get('assignments')
  assignments(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(listAssignmentsQuery)) q: ListAssignmentsQuery,
  ) {
    return this.capacity.listAssignments(a, q);
  }
  @Post('assignments')
  createAssignment(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(createAssignmentBody)) b: CreateAssignmentBody,
  ) {
    return this.capacity.createAssignment(a, b);
  }
  @Delete('assignments/:id')
  @HttpCode(204)
  async deleteAssignment(@CurrentActor() a: Actor, @Param('id', UuidPipe) id: string) {
    await this.capacity.deleteAssignment(a, id);
  }

  @Get('holidays')
  holidays(@CurrentActor() a: Actor, @Query(new ZodPipe(listHolidaysQuery)) q: ListHolidaysQuery) {
    return this.capacity.listHolidays(a, q);
  }
  @Post('holidays')
  createHoliday(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(createHolidayBody)) b: CreateHolidayBody,
  ) {
    return this.capacity.createHoliday(a, b);
  }
  @Delete('holidays/:id')
  @HttpCode(204)
  async deleteHoliday(@CurrentActor() a: Actor, @Param('id', UuidPipe) id: string) {
    await this.capacity.deleteHoliday(a, id);
  }

  @Get('leave')
  leave(@CurrentActor() a: Actor, @Query(new ZodPipe(listLeaveQuery)) q: ListLeaveQuery) {
    return this.capacity.listLeave(a, q);
  }
  @Post('leave')
  createLeave(@CurrentActor() a: Actor, @Body(new ZodPipe(createLeaveBody)) b: CreateLeaveBody) {
    return this.capacity.createLeave(a, b);
  }
  @Post('leave/request')
  requestLeave(@CurrentActor() a: Actor, @Body(new ZodPipe(requestLeaveBody)) b: RequestLeaveBody) {
    return this.capacity.requestLeave(a, b);
  }
  @Post('leave/:id/decision')
  @HttpCode(200)
  decideLeave(
    @CurrentActor() a: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(decideLeaveBody)) b: DecideLeaveBody,
  ) {
    return this.capacity.decideLeave(a, id, b);
  }
  @Post('leave/:id/cancel')
  @HttpCode(200)
  cancelLeave(
    @CurrentActor() a: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(cancelLeaveBody)) b: CancelLeaveBody,
  ) {
    return this.capacity.cancelLeave(a, id, b);
  }

  @Get('allocations')
  allocations(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(listAllocationsQuery)) q: ListAllocationsQuery,
  ) {
    return this.capacity.listAllocations(a, q);
  }
  @Post('allocations')
  createAllocation(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(createAllocationBody)) b: CreateAllocationBody,
  ) {
    return this.capacity.createAllocation(a, b);
  }
  @Patch('allocations/:id')
  updateAllocation(
    @CurrentActor() a: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateAllocationBody)) b: UpdateAllocationBody,
  ) {
    return this.capacity.updateAllocation(a, id, b);
  }
  @Delete('allocations/:id')
  @HttpCode(204)
  async deleteAllocation(@CurrentActor() a: Actor, @Param('id', UuidPipe) id: string) {
    await this.capacity.deleteAllocation(a, id);
  }
}
