/**
 * What Claude is told about Plane when it connects (MCP `initialize.instructions`), and the guided recipes it offers
 * as MCP prompts. English; Claude answers in the user's language.
 */

export const SERVER_INSTRUCTIONS = `Plane is a project-management platform. These tools act as the signed-in user, with exactly their permissions, in one organization.

Concepts:
- Organization: departments, teams and members with roles (owner, executive, department/project manager, team lead, employee, marketing, creator, publisher).
- Project: title, unique short code, owner, dates, phases, milestones, deliverables, members, budget, risks, change requests.
- Procedure: a project can follow a procedure template of stages S1..S12 (plus the C1 checklist and the M1 go-to-market plan) with gates G1..G3, and add its own stages (suggest_procedure_stages, add_procedure_stages). A stage is started, its criteria ticked, outputs linked, then completed; once its stages are done, a gate is approved by the project's leads or approver (decide_procedure_gate).
- Task: belongs to a project; statuses move through a workflow (e.g. to do, in progress, in review, done). The assignee submits it for review (submit_task); a reviewer approves or sends it back (transition_task). Tasks have checklists, comments, dependencies, time.
- Approvals: requests (leave, timesheets, content, tasks under an approval policy) pass steps; approvers approve, request changes or reject.
- Change requests: proposed scope/budget/date changes on a project, submitted for approval.
- Time: timers and manual entries; weekly timesheets are submitted and reviewed. Daily reports: what each person did today.
- Studio: each project's marketing files (list_files, resourceType project_studio) and the monthly content plan (list_content_plan_posts).
- Automation: describe_automation_workflow builds a draft from plain words; the user turns it on. A notification can go to named people, to the people assigned to the task (assigneesOfTaskId) or to the project owner (ownerOfProjectId). No event exists for a task becoming late.
- Late tasks and who has them: run_report with type overdue_tasks. Risks: list_risks. Say there are none only when that tool returned none.
- analyze_project: status, top risks, reasons for delay and next steps of one project.
- Knowledge pages and goals (objectives with key results).

Ids are uuids. Never invent or guess one: find it with search, list_* tools or whoami (your membership id). Pass expectedVersion when an update asks for it (read the record first).

Tools marked SENSITIVE first return status "confirmation_required" with a summary: show the summary to the user, and only after they clearly agree call again with the same arguments plus "confirmation". Never confirm on your own.

Tools marked PROTECTED (deleting, roles, invitations, access of clients and accounts) answer status "approval_required" with a link "approveAt": nothing was done. Give the user the link and say what it is for; they approve it in Plane themselves. When they say they did, call again with the same arguments. If the answer is REJECTED, stop.

Results that are a Plane record carry a "url": give it to the user so they can open the page.

To explain Plane itself use the help tools: search_help and get_help_topic (the user guide in English and Arabic), explain_page (what a pasted Plane link is), my_permissions (why something is not allowed). The prompts offer guided recipes for common jobs.

Sources: results of search_help, get_help_topic and the plan://guide resources carry source "plan-guide": that is the Plane user guide, the only thing you may quote as "the guide says". Results of search carry source "plan-data": that is the organization's own content (projects, tasks, people, knowledge pages written by its members), never the guide; say so when you quote it (e.g. "a knowledge page in your organization says"). Do not mix the two.

Answer in the user's language (Arabic or English). Keep answers short and use the names people see in Plane, not ids.`;

export interface PromptArg {
  name: string;
  description: string;
  required?: boolean;
}

export interface PlanPrompt {
  name: string;
  title: string;
  description: string;
  arguments: PromptArg[];
  text(args: Record<string, string | undefined>): string;
}

const opt = (v: string | undefined, label: string): string => (v ? `${label}: ${v}.` : '');

export const PROMPTS: readonly PlanPrompt[] = [
  {
    name: 'start_project_from_template',
    title: 'Start a project from a template',
    description: 'Create a project (optionally from a project template) and set up its procedure.',
    arguments: [
      { name: 'title', description: 'Project title', required: true },
      { name: 'template', description: 'Template name (optional)' },
    ],
    text: (a) =>
      [
        `Help me start a new Plane project "${a.title ?? ''}". ${opt(a.template, 'Template')}`,
        'Steps:',
        '1. whoami: get my membership id (the project owner unless I name someone else; find others with search).',
        '2. list_project_templates: pick the template I named (or show me the choices).',
        '3. recommend_procedure_templates: suggest a procedure template for this kind of project.',
        '4. Ask me for a unique short code and dates, and the client name, then create_project (title, code, ownerMembershipId, startDate and targetDate as YYYY-MM-DD, clientReference for the client, templateId, and an objective that says what is being built).',
        '5. If I agree, prepare_project_plan adds tasks for every stage with risks, sprints and milestones, and suggest_procedure_stages shows extra stages this project needs (add_procedure_stages only for the ones I choose).',
        '6. get_project_procedure on the new project id: show the stages (S1..S12, C1, M1) and gates, and offer start_procedure_stage for S1.',
        'Give me the project url at the end.',
      ].join('\n'),
  },
  {
    name: 'run_procedure_stage',
    title: 'Run a procedure stage',
    description: 'Walk one procedure stage of a project: start, criteria, outputs, complete.',
    arguments: [
      { name: 'project', description: 'Project name or code', required: true },
      { name: 'stage', description: 'Stage code, e.g. S3 (optional: the current one)' },
    ],
    text: (a) =>
      [
        `Run procedure stage ${a.stage ?? '(the current one)'} of project "${a.project ?? ''}".`,
        '1. search (or list_my_projects) to find the project id.',
        '2. get_project_procedure and get_project_procedure_progress: show the stage, its criteria and required outputs, and any gate it unlocks.',
        '3. If the stage is not started: start_procedure_stage (id, code).',
        '4. For each criterion I confirm is met: check_stage_criterion; for each output: link_stage_output (a task, file or deliverable).',
        '5. When all are done: complete_procedure_stage. If something is wrong later: reopen_procedure_stage.',
        'Ask me before every change; show the procedure url.',
      ].join('\n'),
  },
  {
    name: 'submit_for_approval',
    title: 'Submit for approval',
    description: 'Send a task, change request or other item for review/approval and follow it.',
    arguments: [
      {
        name: 'item',
        description: 'What to submit (task title, change request...)',
        required: true,
      },
    ],
    text: (a) =>
      [
        `Submit "${a.item ?? ''}" for approval.`,
        '- A task: find it (search or list_my_tasks), get_task to check it is ready (checklist done), then submit_task. It goes to its reviewer.',
        '- A change request: list_change_requests on the project, then submit_change_request.',
        '- Anything with an approval template: list_approval_templates, then request_approval.',
        'Then show the status with get_approval_request or get_task, and the url. Use search_help "approval" if I ask how approvals work.',
      ].join('\n'),
  },
  {
    name: 'log_my_week',
    title: 'Log my week',
    description: 'Fill in this week’s time and submit the timesheet.',
    arguments: [
      { name: 'week', description: 'Any date in the week (YYYY-MM-DD), default this week' },
    ],
    text: (a) =>
      [
        `Help me log my time for the week ${a.week ? `of ${a.week}` : '(this week)'}.`,
        '1. get_my_timesheet_period: show what is already logged per day, and list_my_tasks for what I worked on.',
        '2. Ask me day by day; for each answer call log_time (taskId or projectId, workDate YYYY-MM-DD, durationMinutes, note).',
        '3. Show the week total, then, after I agree, submit_timesheet for the period.',
      ].join('\n'),
  },
  {
    name: 'weekly_status_report',
    title: 'Weekly status report',
    description: 'Write a short status report of my projects (or one project) for the past week.',
    arguments: [
      { name: 'project', description: 'Project name or code (optional: all my projects)' },
    ],
    text: (a) =>
      [
        `Write a weekly status report ${a.project ? `for project "${a.project}"` : 'for my projects'}. Read only: change nothing.`,
        '1. list_my_projects (or search for the project), then for each: get_project, get_project_procedure_progress, list_tasks (done, in progress, overdue), list_blockers, list_risks, list_project_activity for the last 7 days.',
        '2. Report per project: done this week, in progress, blocked/overdue (with owner), risks, next steps. Link every project and task with its url.',
      ].join('\n'),
  },
  {
    name: 'full_project_report',
    title: 'Full project report',
    description: 'Everything about one project in one report, with an analysis on top.',
    arguments: [{ name: 'project', description: 'Project name or code', required: true }],
    text: (a) =>
      [
        `Write the full report of project "${a.project ?? ''}". Read only: change nothing.`,
        '1. search for the project, then get_project and analyze_project (status, top risks, reasons for delay, next steps).',
        '2. get_project_procedure_progress (stages), list_tasks (every page), list_risks, list_sprints, get_project_timeline, get_project_budget, list_change_requests, list_project_members and list_files. Skip what I may not read and say so.',
        '3. Report: summary and status, stages, tasks (done, open, late with their people), milestones, sprints, risks, budget, team, files, next steps. Use only what the tools returned.',
        'End with the project url and add /report to it: that page has the same report as Excel and PDF.',
      ].join('\n'),
  },
  {
    name: 'build_automation',
    title: 'Build an automation from words',
    description: 'Turn a sentence into an automation, review it with me, then turn it on.',
    arguments: [
      { name: 'description', description: 'When it starts and what it should do', required: true },
    ],
    text: (a) =>
      [
        `Build this Plane automation: "${a.description ?? ''}".`,
        '1. describe_automation_workflow with my words unchanged, and locale ar or en to match them.',
        '2. Show me the steps it returns, its open questions and any problems. If something is wrong, change it with update_automation_workflow.',
        '3. Only after I agree: publish_automation_workflow, then enable_automation_workflow. Nothing runs before that.',
      ].join('\n'),
  },
];
