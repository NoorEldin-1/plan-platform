# Capacity and workload (task 3.10)

All amounts are whole minutes and all ratios are whole basis points (10000 = 100 %), rounded half up. There is no
floating point anywhere in the calculation (`apps/api/src/modules/capacity/capacity.math.ts`).

## Formula

- Available = scheduled working minutes - holiday minutes - approved leave minutes, per day, never below zero.
- Planned utilization = assigned effort in the period / available minutes.
- Zero available minutes is an explicit state: utilization is `null`, the state is `unavailable` with a reason
  (`no_schedule`, `no_working_time`, `holiday_or_leave`), and any effort planned against it sets
  `scheduledWorkOnUnavailable`. There is no division by zero and no 0 % that could be mistaken for "idle".
- Assigned effort that lands on days with no available time is reported separately (`unavailableEffortMinutes`, a part of
  assigned). Open tasks without an estimate are counted (`unestimatedTasks`) and never valued at zero. Open tasks without
  dates cannot be placed in a week and are reported under `unscheduled`.

## Rulings where the specification is silent

- Schedules: one shift per ISO weekday in an IANA zone; a shift that crosses midnight belongs to its start day. Its length is
  measured on real clock time, so a night shift over a clock change is an hour shorter or longer. A start time that does
  not exist (clocks go forward) moves forward by the gap; a time that happens twice means its first occurrence.
- A member works to the latest dated assignment on or before the day, else the organization default schedule, else none.
- A holiday removes the scheduled time of its day. On a day without a shift it removes nothing (no double counting, never
  negative). Leave removes what a holiday left; partial leave removes at most the remaining time. Only approved leave
  counts; cancelled leave gives the time back.
- Task effort: the estimate is split equally between assignees (remainder to the first ids, so parts add up exactly) and
  spread evenly over the scheduled working days of the task's start-to-due window (the first days take the remainder).
  A window without a working day puts the effort on its due day. Only open tasks (not completed, not cancelled).
- Allocations are reservations, shown beside the plan and flagged when they exceed available time: a percentage applies to
  available minutes; hours per week are prorated by working days inside the week. They are not added to task effort.
- Weeks run Monday to Sunday and are clipped to the requested period (at most 366 days). Actual time is the sum of recorded
  time entries by work date; voided entries do not count.
- "Team" views use the department (the data model has no team membership).

## Access

- Everybody with `timesheet.log` sees their own workload. `workload.read` shows the people of the departments or projects
  where it is held (organization-wide grant: everybody). Work in projects the caller cannot read counts in the totals but is
  shown only as minutes, without task or project names.
- Schedules and holidays are organization-wide: `workload.manage` on the organization. Assignments and leave need it on the
  person's department, allocations on the project.

## Leave requests (fix round 1)

- A member requests leave with `POST /capacity/leave/request` (status `pending`, source `requested`). The request goes through the
  approval engine with the `leave_request` resource type. An organization must have an active `leave_request` template, otherwise
  the request is refused with 422 `LEAVE_APPROVAL_NOT_CONFIGURED`.
- A manager decides with `POST /capacity/leave/:id/decision` (approve, or reject with a reason of 3 characters or more). The engine
  hook moves the entry to `approved` or `rejected`; the member is notified by the engine event `approval.decided`.
- Only `approved` leave reduces availability. Pending, rejected and cancelled leave never count (shared in `capacity.availability.ts`).
- A member may withdraw their own pending request. Approve and cancel race on the approval request row lock, so exactly one wins.
- Managers can still record leave directly (`POST /capacity/leave`, source `recorded`, approved at once, audited).
- The executive dashboard workload metric uses the same availability: the people holding open assigned leaf work, over the
  report period; zero available time is shown as unavailable.
- Estimates of 0 minutes count as estimated (only a missing estimate is "unestimated").
- UI: `/me/leave` for members, and assignments, leave decisions and allocations on `/organization/schedules`.
