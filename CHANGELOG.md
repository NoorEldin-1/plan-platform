# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Notification e-mails can be stopped from the e-mail itself: a link in the text and the `List-Unsubscribe` headers, so the button of Gmail and others works with one click and without signing in. It turns off the e-mails of that one category; security alerts and escalations cannot be turned off.
- Content plan: the link to One OS, the tool that publishes the posts. An admin connects it with a key (Admin, Integrations); ready posts are sent from the plan, and status, links, numbers and a new time come back by themselves. Changes are sent again on request and a post can be taken back. Also over MCP (`get_one_os_connection`, `send_content_plan_posts_to_one_os`, `take_content_plan_post_back`). Nothing of it shows until `ONE_OS_API_URL` is set.
- Content plan in the Studio: the month as a table (choose the columns, change status, rating and notes in place) or a calendar, cards on a phone, a panel per post with its own text and results per platform, the idea bank, a guided import of Excel and CSV with review and undo, and export to Excel or CSV. The Studio opens on it; the project files are its own tab. English and Arabic.
- Content plan: a monthly plan of social posts for the company and for each project, with platforms, own text per platform, publishing marks, links, rating and numbers, late posts and an idea bank. Over the API and MCP (`list_content_plan_posts` and the tools next to it).
- Content plan: import from a spreadsheet in steps: rows are checked first, duplicates are found, nothing enters the plan before confirmation, and a whole import can be undone. Over the API and MCP.
- MCP sign-in from Muse (Meta AI): the `plan-mcp` client accepts its return address.
- Procedure gates (G1-G3) are approved or sent back on the project's Work tab, by the project's owner and managers, organization owners and the gate's approver. Also over the API and MCP (`decide_procedure_gate`).
- Project profile: add links, project files and notes by hand to Structure, Logic, Environment links and Marketing, next to what the stages fill in. Environments can be edited. Also over the API and MCP (`add_profile_item`, `update_profile_item`, `remove_profile_item`).
- Delete a project's files (Files tab, Studio and deliverable versions), for the project's owner and managers and organization owners. A file that is shared with the client, handed in with a task or linked to a stage is kept, and Plane says why. Also over the API and MCP (`delete_file`).
- Chat (behind the `chat` feature flag, off by default): a company channel, a channel per project, public and private channels, direct messages and groups, with live delivery, editing, mentions, unread counters and drafts. A Chat page in the sidebar with a live badge, for desktop and phone, in English and Arabic. Also available over the API and MCP.
- Chat: replies in threads, emoji reactions, files and pictures (virus checked), pinned messages, search (Arabic words are found with or without hamza and vowel marks), muting, who is writing and who is online, and links to a single message.
- Chat: a task from a message, a live card for tasks made or linked there, the way back from the task to the message, and project updates (completed tasks, milestones, status) in the project's channel, which its managers can switch off.
- Chat: a summary of what you missed in a conversation: who wrote, where you are mentioned and, with AI on, the main points, each leading to its message.
- Chat: organizations can choose how many days messages are kept (Admin, Settings). Older messages and their files are deleted for good, unless a legal hold covers them. Off by default.
- Chat: notifications of the browser while Plane is closed, for direct messages, mentions and answers in your threads. Each person turns them on per device; they show who wrote, never the text. Needs `VAPID_*` keys in the environment.
- Deployment as separate services: ready-made images for the proxy and the sign-in service, a release service that backs up and migrates before new versions start, and a daily backup service.
- Change a team member's project role in place from the project's Team card, without removing and adding them again. For the project's owner and managers and organization owners.

- Operations: watchers that mail when a service, disk, memory, the database, the queue store, a certificate or the backups have a problem, and a job that keeps encrypted backup copies on another host (`infrastructure/ops`).
- MCP: “Connected apps” in Connections shows the AI apps a person signed in with and disconnects them at once; whoever may suspend a member can cut that member's apps and tokens. Connecting an app now asks for consent on its own page and lasts 30 days at most. Apps connected before must be connected once more.
- A login disabled in Keycloak ends the person's access tokens within 5 minutes (`infrastructure/ops/sync-disabled-logins.sh`).
- Releases go through a merge request on the production copy, which takes only commits whose full CI run is green.

### Changed
- Deleted files are now removed from the file storage for good, 30 days after they were deleted (`FILE_PURGE_AFTER_DAYS`); uploads that were never finished go after a day and report exports when they expire. Files under a legal hold are kept, and every removal of a deleted file is in the audit log.
- MCP: a token issued to an AI app opens the MCP endpoint only, never the rest of the API. Suspending or removing a member revokes their personal tokens and connected apps for good.
- MCP: deleting, roles, invitations, client access, suspending, legal holds, AI rules, feature flags, test accounts, social accounts and archiving a project wait for the person's approval in Plane (Connections, “Waiting for your approval”); an AI app can no longer confirm them itself. Deciding approvals and leave and reviewing knowledge pages ask for a confirmation first.
- AI spending is limited from the start: 20 USD per organization and month unless an administrator changes it (Admin, Settings; typed in dollars now), 100 AI requests per person and day outside the assistant chat (`AI_ASSIST_DAILY_CAP`), and the per-minute AI limit covers every route and MCP tool that asks a model.
- MCP: every call of a batch counts against the per-minute limit, at most 20 in one request. With `MFA_ENFORCEMENT=enforce`, administrative tools need a second factor over MCP and in the assistant too.
- AI: no tool shows the stored password of a test account any more, for MCP clients and for the assistant; the assistant cannot store one either. What an action changed is kept and passed on as ids and states only, and values already stored in conversations are removed by this update.
- Backups need only a public key: the host that makes them cannot open them. The backup service runs without root rights and with a read-only key to the files. **Before updating a compose installation:** the key file and the backup volumes must belong to uid 70, and `BACKUP_OFFSITE_MODE` must say how copies leave the host (`docs/deployment.md`).
- Live updates and chat stop at once when somebody is suspended, removed, or loses the access to a project, on every open tab. The periodic check (`REALTIME_REVALIDATE_SECONDS`) is a backstop and may be at most 120 seconds in production.
- API and MCP: changing a project's status needs `expectedVersion`, and so do budget settings once they exist, so a change made meanwhile by somebody else is not overwritten.
- Procedure gates are decided by somebody who did not do the work: whoever completed a stage of the phase cannot approve its gate, owners included, from the project or from Approvals.
- Support access opens only what its scope names: pages that need no permission (chat, notifications, people, invitations) are closed to support operators.
- Invitations: only organization owners invite into roles other than Employee. An invitation ends when the person who sent it is suspended or removed, and is checked again against that person's current rights when it is accepted.
- Side panels have a new layout: the title and the actions stay in place while the content scrolls, and the page behind stays readable. A stage's requirements show how much is left, and outputs are linked to a knowledge page or project file by name instead of by id.
- The Profile tab is laid out again: sections side by side with what belongs in each, forms in a dialog, and a question before anything is deleted.
- Chat: your own messages are on the other side, in a graphite bubble, in conversations and threads.
- People whose project role is "Reviewer" review the tasks of that project (start the review, complete, request changes), and whoever a task names as its reviewer reviews that task, whatever their role in the organization is. The owner of the organization and a project's owner and managers review every task of the project, their own too, so work does not wait when no reviewer is there; nobody else reviews their own work. On the board a submitted task goes to Completed in one move.
- The Team card lists each person once, with the role and the remove button on the same line. Removing someone asks first.

### Fixed
- Finishing large uploads at the same moment no longer fills the memory of the API: the file is checked in pieces, a few at a time, and the web app waits for its turn when the server is busy (`UPLOAD_BUSY`). The virus scan limits the files it holds in memory as well.
- A project that follows a procedure is marked Delivered only when its gates are approved and its required stages are finished; the message names what is missing.
- Managers can no longer record approved leave for themselves: their own leave is a request that somebody else approves.
- Archiving or deleting a project cancels the approvals that were waiting on it. Before, they stayed in the inbox and could not be decided.
- Reopening a stage cancels the approval its gate was waiting for, so the stage can be completed again; gates after it go for approval by themselves once they are passed, and stages behind a gate that is open again cannot be completed.
- AI: a record id that begins with digits only is no longer taken for a phone number and hidden from the model.
- Chat: the list of conversations follows the project at once when somebody joins it or it is renamed, archived or restored, and a channel brought back from the archive can be written in again without loading the page.
- "Change status" for several tasks in the list and backlog hands work in (it asks for one note) and completes submitted tasks in one move, like the board. A task that is skipped says what to do about it.
- Lists show their bullets and numbers, and code its background, in messages and comments.
- Addresses written in messages and comments are links (with or without https://, and e-mail addresses), shown short; pages of Plane open in the same tab, and a link whose words name another site shows where it really goes.
- Chat: pictures open large in the page with the arrow keys to go through them, videos and sound play in place, files show their type, and chosen pictures have a thumbnail before sending. "Copy link" on every message.
- Chat: a text that is too long stays in the field with the reason, very long messages are folded, cells and rows pasted from a spreadsheet stay apart, and quick presses on a reaction always end as the last one.
- Chat: the screen no longer starts again from its loading shape when the session is renewed or the language changes after another conversation was opened. Voice notes (`.ogg`, `.opus`) can be uploaded.
- Chat: a pressed conversation opens at once. On a slow computer the previous one stayed open for a moment and could receive the message.
- Chat: after choosing files the text field has the focus, so Enter sends them.
- Chat: Escape closes the windows for finding a person or a conversation. A message sent while its files are still uploading goes by itself when they are ready, an upload that was cut off can be tried again, a file stopped by the virus check says so before sending, and a refused message says why.
- The top bar fits phones and tablets: notifications and the account were outside the screen. On a phone the guide, the language and the theme are in the account menu, and the search field takes the whole bar while you type.
- Times such as "5 minutes ago" no longer make a page render twice when the clock of the computer is not exact.
- The API stops within a second when Valkey is down. It could wait for ever for its connection to close.
- Removing a member works for people who already have tasks, time or other work; it failed with "Something went wrong". They lose every access and leave their projects, their unfinished tasks have nobody assigned, and finished work keeps their name. They can be invited again. Somebody who owns projects is removed after those projects have another owner.

## [1.4.5] - 2026-12-23

### Added
- Edit task: one form with every detail of a task (title, description, acceptance criteria, people, priority, dates, estimate, phase, stage, parent task, tags and custom fields).
- Delete task, with a confirmation; its subtasks go with it.
- Both are for the project's owner and managers and for organization owners. The API and the MCP tool `delete_task` follow the same rule. People assigned to a task keep editing it as before.

## [1.4.4] - 2026-12-22

### Changed
- Only organization owners give roles to members and take them away. Department and project managers no longer see "Manage roles", and the API and MCP refuse them. Sharing a project with its clients is unchanged.

### Fixed
- The members list named a role on one project "Department"; it now says "Project", and the same role on several projects is one line with a count.

## [1.4.3] - 2026-12-22

### Changed
- People see only the projects they are in; organization owners see all of them. A wide role (executive, department manager) no longer opens every project, and the Visibility choice is gone from the project screens.
- Editing a project's details, plan, team and status, and deleting it, is for the project's owner and managers and for organization owners only.
- Somebody who creates a project for another owner is added to it as a manager.

### Fixed
- Markdown files (`.md`, `.markdown`) upload from every browser.

## [1.4.2] - 2026-12-22

### Added
- Delete a project from its Actions menu or the projects list: type its code to confirm. It disappears for everyone; the audit trail keeps it. API `DELETE /projects/:id`, MCP `delete_project`.
- Edit details covers every detail: owner, Arabic name, visibility, budget and currency, and scope, next to name, client, department, dates and objective.
- The owner and the managers of a project see everything in it, budget included, and can run it, whatever their role in the organization is. They gain nothing outside the project.
- Upload more kinds of files: old and new Word, Excel and PowerPoint, OpenDocument, RTF, Outlook messages, JSON, more image types (HEIC, TIFF, BMP, AVIF), PSD, AI and EPS, audio, MOV and WebM video, ZIP, RAR and 7Z. Each file's content is still checked and scanned; programs, HTML and SVG stay refused.

### Fixed
- Office, ZIP and CSV files upload from computers whose browser gives them no type or another name for it.

## [1.4.1] - 2026-12-22

### Changed
- Submitting a task for review needs a note or a file, not always a file. MCP `submit_task` accepts a note alone.
- Dragging a card to Submitted on the board asks what was done and submits the task.

## [1.4.0] - 2026-12-22

### Added
- Procedure role **Checklist**: it owns stage C1 Pre-launch checklist, has its own default person, and the starting plan gives that person the C1 tasks. Running projects keep their stage owners.
- The starting plan of S1 Idea and scope includes writing the statement of issue.

### Changed
- The project owner role of a new project is filled with the person who creates it, unless the organization set a default.

## [1.3.3] - 2026-12-22

### Fixed
- Automations from a description always reach the people assigned to the task, name the task by its code, and a regular reminder about late tasks can be turned on as it is.
- The Sprints page shows the task status in Arabic.
- Suggested templates in a new project keep their full width after you visited the backlog.

## [1.3.2] - 2026-12-22

### Changed
- The starting plan puts its tasks in the sprint of their due date, and the Sprints page says what a sprint is.
- The Arabic name of the backlog is now «قائمة الانتظار»; the old one read like "late tasks".

### Fixed
- Knowledge search shows an answer only when the sources really hold it; otherwise it says so and points to Ask Plane.
- Described automations reach the project owner and the assignees, a scheduled automation can no longer refer to a task it does not have, and a request about a task becoming late says what is possible.
- Where a second factor is enforced, a correct one-time code is no longer refused when the sign-in crosses a clock second.

## [1.3.1] - 2026-12-22

### Added
- MCP: recipes `full_project_report` and `build_automation`, explanations of the report and new automation pages, and a project recipe with client name, starting plan and extra stages.
- Automation notifications can go to the people assigned to the task and to the project owner, whoever they are when it runs.

### Fixed
- "Analyse the project" uses the AI answer when the model wraps its next steps differently, and its advice names the project's own tasks and risks.
- Automation from a description no longer limits itself to a project or person you did not name, answers in the language you wrote in, and explains requests it can only partly do.
- The assistant reads the risk register and the overdue report before it answers about risks or late tasks. Knowledge search stays inside the project a question names and says when its sources do not hold the answer.
- AI suggestions and summaries come back in Arabic when the request is in Arabic.
- People with several tabs open are no longer signed out when their session renews.
- On a phone, the projects, risks and report tables scroll inside their card instead of moving the whole page.
- The dashboard says "My open tasks" for the number that counts only your own tasks.
- Suggested stages come from details of the project itself, not general advice, and the selected stage stays readable under the pointer.
- The project status line leaves out the next stage's date when there is none.

## [1.3.0] - 2026-12-22

### Added
- Projects: one tab bar on every project page. The Overview sums up every other tab; the new **Work** tab joins the procedure stages with the board, list, backlog and calendar.
- "Analyse the project" on the Overview: status, top 3 risks, reasons for delay and next steps. AI words it when AI is on; it is calculated otherwise. API `POST /projects/:id/analysis`, MCP `analyze_project`.
- Procedure templates version 2: the C1 checklist before S10 and the M1 go-to-market plan before S11. Running projects keep their version.
- Extra stages: suggestions from the project's details and stages of the project's own (X1, X2…). API `POST /projects/:id/procedure/stage-suggestions` and `/stages`, MCP `suggest_procedure_stages` and `add_procedure_stages`.
- Suggested starting plan: tasks for every stage plus risks, sprints and milestones (MCP `prepare_project_plan`).
- Automation from a description: write what should happen, AI builds a draft, you turn it on. API `POST /automation/workflows/describe`, MCP `describe_automation_workflow`.
- Reports: overdue tasks, team performance and risks, charts, and a full report per project (Excel or PDF).
- Goals: link a goal to projects, progress from those projects, and a late alert.
- Create project: client name and project files in the details step.

### Changed
- The product name shown to people is **Plane**.
- Studio is now a library of images, designs and files per project.
- Workload is rebuilt: weekly capacity per person, overdue work counted, and tasks edited in place.

## [1.2.21] - 2026-12-21

### Fixed
- Project health now reports overdue tasks (`overdueTasks`, open tasks past their due date) next to overdue milestones, so the assistant no longer says there is no overdue work when tasks are late (VIDEO-12).

### Changed
- Deploys fail (and roll back) when `GET /api/v1/version` does not report the tag being deployed.

## [1.2.20] - 2026-12-21

### Fixed
- PLAN Assistant: a project status question («ما حالة مشروع …؟», "status of project …") always reads the project and its health first, from the named project or the page the person is on, instead of relying on the model's tool choice (VIDEO-6).

### Added
- `GET /api/v1/version` returns the running release tag, to confirm deploys.

## [1.2.19] - 2026-12-21

### Fixed
- Search precision: a meaning-based (semantic) hit with no keyword match is shown only when it is a strong match (projects 0.55, tasks and knowledge pages 0.5 similarity), so a search such as «طلبات الإجازة» no longer lists an unrelated project. Keyword hits are never dropped.
- Audit rows written as a side effect of an action (for example `change_request.approved` after an approval decided through MCP, leave and gate outcomes, procedure tailoring) now keep the channel and the app name of the action.

### Changed
- MCP results are labelled by source: help tools and `plan://guide` resources return `source: "plan-guide"` with the guide section and a `/guide#...` link; `search` hits return `source: "plan-data"` with their record type. Tool descriptions and server instructions tell the app to quote the guide only from the help tools.
- The audit "via" badge and the recent MCP activity list show friendly app names (Claude, Claude Code, Claude Desktop, ChatGPT, Cursor, VS Code, MCP Inspector) instead of raw client names; unknown names are shown trimmed to 40 characters. The raw name is stored unchanged.
- The Arabic text of the Connections page and of the guide section on MCP is now in Modern Standard Arabic.

## [1.2.18] - 2026-12-21

### Added
- "Recent MCP activity" on the Connections page (`/me/connections`): your last 20 actions through MCP clients in this organization (when, what, which app), with an empty state. Only you see your own rows; no audit permission is needed. API: `GET /me/mcp-activity` (flag "MCP server").

### Changed
- Search cost guard: the meaning-based half of search (one AI embedding call) runs only for a deliberate search. The search page asks for it on submit (`semantic=1`); requests without it are keyword only. The MCP and assistant `search` tool stays hybrid by default.
- Query embeddings are cached in the API (up to 1000 queries for 10 minutes, keyed by model and normalized text, no user or organization data): repeating a search costs no AI call and no budget.
- At most 30 meaning-based searches per user per organization per minute; beyond that search quietly answers by keyword only.
- ClamAV healthcheck now checks that clamd itself answers, and deploys and rollbacks restart an unhealthy ClamAV and wait for it (bounded, logged).

### Fixed
- The worker no longer waits for ClamAV to start, and its readiness no longer fails while ClamAV is down. Uploads scanned during a ClamAV outage stay pending (never served as clean) and are retried with backoff for much longer instead of giving up after a few attempts.

## [1.2.17] - 2026-12-21

### Fixed
- PLAN Assistant: project status questions now use project health (phase, progress, overdue work, risks, next gate) (VIDEO-6).
- PLAN Assistant: answers render Markdown safely (bold, lists, links), RTL-correct, instead of raw `**` (VIDEO-7).
- PLAN Assistant: action cards show a summary and field labels in the interface language with human values, never ids; the header no longer says "Needs your confirmation" after a decision (VIDEO-8).
- PLAN Assistant: permission is checked before an action card is prepared; denied requests are refused up front (VIDEO-9).

## [1.2.16] - 2026-12-21

### Added
- "Connections" page (your menu → Connections, `/me/connections`): the organization's MCP server address with Copy, step-by-step setup for claude.ai (Your own OAuth client, Client ID `plan-mcp`), Claude Code, Claude Desktop and other MCP clients. Visible only when the organization turns on "MCP server".
- Personal tokens for MCP clients that cannot sign in with OAuth: create (read only or read and write; 30, 90 or 365 days; the token is shown once), list (scopes, prefix, created, last used, expiry) and revoke.
- Guide: new "Connect Claude and other AI apps (MCP)" section (English and Arabic).
- `docs/mcp.md`: MCP server reference (address, OAuth and token setup per client, scopes, confirmation of sensitive tools, rate limit, audit, revocation, troubleshooting).
- MCP conformance tests for every tool (schema, permissions, confirmations, error shapes) and a daily live check of the production MCP endpoint with the official MCP Inspector.
- Search understands Arabic word forms: «طلبات الإجازة» finds «طلب الإجازة» (alef / ya / ta marbuta forms, diacritics and tatweel are ignored, common prefixes like ال / و / بال and plural or possessive endings are stripped); English plurals match their singular. Applies to projects, tasks and knowledge pages, on PostgreSQL and Meilisearch.
- Search by meaning: when AI is on for the organization and its AI search index has content, the search box, the MCP `search` tool and the Plan Assistant also find records by meaning, across Arabic and English (for example "leave requests" finds «صفحة طلب الإجازة»). Each result is checked with the same read rules as before, so nothing you cannot open is returned. One embedding call per search at most; with AI off, search works as before.

### Changed
- The `search` tool searches every kind of record (projects, tasks, people, knowledge pages) unless a type is asked for, and its description tells AI models to pass a type only when the user wants one kind.

### Fixed
- MCP sign-in from Claude Code, Claude Desktop and MCP Inspector: the `plan-mcp` client now accepts their local loopback redirect (`http://127.0.0.1` / `http://localhost`, any port).
- MCP and Plan Assistant tools: when a service PLAN depends on is unavailable (for example file or export storage), the tool now answers `UNAVAILABLE` with the reason instead of an internal error.
- Deploys now re-render and reload the edge (nginx) configuration, so edge changes such as the MCP discovery route reach production.

## [1.2.15] - 2026-12-21

### Fixed
- Plan Assistant: when your role cannot do what you asked (for example deleting tasks), it now says so plainly and never offers an action on a different kind of item, such as a task template, instead.
- Plan Assistant: your message is saved before the answer starts, so closing the panel or a cut connection no longer loses it; the answer appears in History.

### Changed
- One name for the assistant everywhere: "PLAN Assistant" / «مساعد PLAN», with the button "Ask PLAN" / «اسأل PLAN».
- The older AI page is renamed "AI suggestions" / «اقتراحات الذكاء الاصطناعي», so it is not confused with the PLAN Assistant.
- Plan Assistant sends smaller tool descriptions to the AI model, which costs fewer tokens per step.
- OpenAI text-embedding-3 models are asked for 768 dimensions (the platform's vector size), so they can be used for AI search indexing.

## [1.2.14] - 2026-12-21

### Added
- MCP server explains PLAN itself: on connect, Claude gets a short description of PLAN (projects, procedure stages and gates, tasks, approvals, change requests, time, Studio), how to find ids, the confirmation rule for sensitive actions, and to answer in the user's language.
- MCP help tools: `search_help` and `get_help_topic` (the user guide, English and Arabic), `explain_page` (what a pasted PLAN link is, what you can do there and which tools do it), `my_permissions` (what you can and cannot do, and your roles).
- MCP resources `plan://guide/<section>` (markdown, `?lang=ar` for Arabic) and prompts with guided recipes: start a project from a template, run a procedure stage, submit for approval, log my week, weekly status report.
- MCP results for projects, tasks, approval requests, change requests, procedures, knowledge pages, goals and Studio records include a `url` to their page in PLAN.

### Fixed
- MCP sign-in discovery: `/.well-known/oauth-protected-resource/api/v1/mcp/<organization>` now returns the API's metadata instead of redirecting to the sign-in page.

## [1.2.13] - 2026-12-21

### Fixed
- Plan Assistant: after you confirm a change that cannot be done (for example a project you have no access to), the card and the assistant now say why; a confirmation always gets a short reply. Action cards no longer show raw ids.

## [1.2.12] - 2026-12-21

### Added
- "Ask PLAN" in the top bar (shortcut Alt+J): a side sheet to chat with the Plan Assistant in English or Arabic. It knows the page you are on, shows which tools it used, and shows every change as a card you confirm or cancel; confirmed results link to the new task or project. Past conversations are under "History". Visible only when the organization turns on "Plan Assistant" and the person may use AI.
- Guide: new "Plan Assistant" section (English and Arabic).

## [1.2.11] - 2026-12-21

### Added
- Plan Assistant backend (API only, no screen yet): conversations under `/api/v1/ai/agent`, answered through the AI gateway with the shared tools. Reads run directly; every change (create a task, comment, log time, ...) is prepared as an action the user confirms or cancels, valid 15 minutes, written once and audited with the "assistant" channel. Off by default behind the new organization feature "Plan Assistant" (`ai.agent`), needs `ai` and the `ai.use` permission.
- Limits: 6 steps per message, a daily message cap per person (`AI_AGENT_DAILY_MESSAGE_CAP`, default 50), the organization's AI budget and policy.
- Conversations are private to their author and deleted after the AI retention period (at least one hour after the last message).

## [1.2.10] - 2026-12-21

### Added
- MCP server: all shared tools (tasks, projects, search, my work) are available to MCP clients, with the same permissions and audit as the app.
- Personal access tokens for MCP clients without OAuth (`plan_pat_...`, read or read+write, 30/90/365 days, up to 10 per person, revocable). API: `/api/v1/mcp-tokens`.
- Sensitive MCP actions (deleting, closing, removing people) first return a summary that must be confirmed with the user; at most 60 tool calls a minute per person.

## [1.2.9] - 2026-12-21

### Added
- MCP endpoint (first step): `POST /api/v1/mcp/<organization id>` lets an MCP client such as Claude sign in with the PLAN account (OAuth through Keycloak, public client `plan-mcp`) and call a first tool, `whoami`. Off by default behind the new organization feature "MCP server" (`mcp.server`).

## [1.2.8] - 2026-12-21

### Added
- Shared tool layer for the coming MCP server and Plan Assistant: every task and project action, plus who-am-I, search, my tasks, my approvals, comment and log time, run through the same permission checks as the app.
- Audit log: actions made through an MCP client (such as Claude) or the Plan Assistant are recorded with their channel and show a "via …" badge.

## [1.2.7] - 2026-12-21

### Fixed
- Template editor in Arabic: the Arabic text field now really comes first (the editor page did not load the procedure styles).

## [1.2.6] - 2026-12-21

### Fixed
- The Arabic description backfill for existing built-in procedure templates now runs (the 1.2.5 migration ran under row-level security and updated no rows).

## [1.2.5] - 2026-12-21

### Fixed
- Arabic UI no longer shows English procedure content: built-in template descriptions have an Arabic text (stored per template; existing organizations are backfilled by migration and copies keep it), keyword-ranking reasons read "الموجز يذكر: …" in Arabic, and the template editor shows the Arabic field first with the English text left-to-right so it reads from its start.

## [1.2.4] - 2026-12-20

### Fixed
- Procedure tailoring log names the S10 merge target in words ("Merged S10 into an internal demo" / "دمج S10 في عرض داخلي") instead of the raw key `internal_demo`.
- Stage drawer: "Remove link" on a linked output is a proper small button with an icon, like the other action buttons.

## [1.2.3] - 2026-12-20

### Fixed
- Approvals: change requests are named by project and change in the UI language; a procedure tailoring request reads "Project · Tailoring request · merge S4 into S3" ("طلب تكييف · دمج S4 في S3") and links to the Procedure tab (no raw id, no English step name).
- A draft procedure project becomes active when its first stage starts (audited as a project transition), so a running or finished project is no longer shown as "draft".
- Stage drawer: saving an output link says why it cannot be saved (empty, or not a full https:// address) instead of a silently disabled button. Any https address is accepted, including one linked elsewhere.

### Added
- Files tab: "Add deliverable" (name, required). Client access explains how to get deliverables to share (for example the proof of concept after S8) and links to Files.

## [1.2.2] - 2026-12-20

### Fixed
- Client portal project page title showed the raw key `portal.project.title`; it now reads "Project" / "المشروع".

## [1.2.1] - 2026-12-20

Fixes found while recording the delivery procedure demo.

### Fixed
- Approvals inbox, "My requests", request detail and the approval notification name procedure gate requests by project and gate in the UI language (for example "HRSD Portal · G1 Management approval") instead of the raw `procedure_gate` type and id, with "Open in project" linking to the Procedure tab. Approval requests carry an optional `subject`.
- A member who may not work on a stage (another role owns it) now sees "Start" and "Mark done" disabled with the reason in the drawer; the API refuses with `STAGE_NOT_OWNER` (403) and the toast explains it in Arabic or English instead of "Access denied". Stages carry `canAct`.
- Stage command errors (locked, not ready, already done, invalid state) are shown in the UI language.
- Client access page of a procedure project explains that deliverables unlock for clients after S8 and shows the current stage (`procedureHold`); the client's portal project page says the work will appear after the quality check (`workHidden`).
- Project profile: credential and environment actions are proper small buttons with icons (reveal / hide, copy, delete, add test account, delete environment), aligned at the row end and wrapping cleanly in RTL and at phone width.
- Tailoring dialog names the stages from the project's own procedure definition (S10 is "Customer POC", S4 "Architecture and framework"); the guide calls S8 "Quality check".

### Verified
- A stage is marked done only by the explicit "Mark done" command: an integration test covers that ticking every criterion and linking every required output leaves it in progress.

## [1.2.0] - 2026-12-20

Delivery procedure and project profile.

### Added
- Delivery procedures: versioned, organization-editable templates (T1-T5 built in) with four phases, twelve stages, three gates, five roles and per-template weights; `/admin/procedures` template editor (weights must total 100) and role defaults.
- New-project wizard step "Delivery procedure": brief, top-3 template ranking (AI when the `ai` flag is on, keyword rules otherwise; "No strong fit" with a hybrid suggestion), chosen reason, role holders, merges and hybrid tracks.
- Procedure tab: stage drawer with exit criteria and linked outputs (https, knowledge page, project file), enforced definition of done, gates decided through the approval engine, calculated progress capped at the first unapproved gate, S7 build tracks, the standard status line (EN/AR) and the tailoring log.
- Tailoring after creation through change requests of kind `procedure_tailoring`: applied when approved (merged stage weight moves to S7, the log row links the change request).
- Project profile tab: environments (https only) and test accounts sealed with `PROFILE_SECRET_KEYS`, reveal audited as `procedure.credential.revealed`, and structure / logic / environment / marketing sections from the linked stage outputs.
- Client portal hides deliverables of a procedure project until S8 is done.
- Permissions `procedure.read`, `procedure.manage`, `project_stage.update`, `project_profile.manage`, `project_secret.reveal`; feature flag `procedures` (default on).

### Changed
- Task progress of procedure projects uses the calculated procedure progress.
- Change requests carry a `kind` and an optional `payload`.
- Production needs the new `PROFILE_SECRET_KEYS` keyring: the API refuses to start without it.

## [1.0.0] - Unreleased

Phase 4 (hardening and release). Entries are added as tasks merge.

### Added
- Workflow automation engine (4.1): triggers (events, schedules, one-time, signed inbound webhooks), conditions and actions, per-run history with replay, approved outbound destinations with signed requests and SSRF protection. Builder UI: TODO(4.2).
- AI gateway (4.3): provider-independent (OpenAI-compatible, Ollama, local gateways), per-tenant AI policy, monthly budgets, prompt redaction, retention, audit, circuit breaker; pgvector image. AI features: TODO(4.4).
- Tenant settings and feature flags (4.6a): per-organization flags with deployment defaults; flagged routes answer 404 `FEATURE_DISABLED` and navigation hides them. Screens: TODO(4.6b).
- Observability (4.7): OpenTelemetry tracing, structured logs with correlation ids, Prometheus metrics, alert rules with unit tests, Alertmanager and Grafana dashboards.
- Documentation (4.12, in progress): installation, user guide in English and Arabic, administrator guide, runbook, known limitations, test evidence skeleton, ADR-006 and ADR-007.
- Search at scale (4.5): Meilisearch adapter per tenant with PostgreSQL fallback and permission re-check, `search.meilisearch` flag. Admin screens (4.6b): `/admin/settings` and `/admin/integrations`.
- TODO: TODO(4.8a/4.8b) security hardening and penetration test, TODO(4.9) performance, TODO(4.10) production packaging, TODO(4.11) backup and recovery.

### Changed
- Upgrading an existing database needs `CREATE EXTENSION vector;` as a superuser before migrating (see `docs/installation.md`).
- The AI budget is a soft cap; the estimate can undercount non-Latin text.

## [0.2.0] - Phase 3 (not yet tagged)

### Added
- Studio: brands, campaigns, ideas, content with versions and approvals through the approval engine, media library, post editor, calendar, publishing queue and analytics, inbox.
- Social provider adapters and scheduling and publishing jobs, verified against local doubles (live checks pending).
- Client portal with explicit per-client sharing and revision-pinned approvals.
- Time tracking and timesheets; capacity, schedules, leave, allocations and workload.
- Reports with asynchronous exports and scheduled reports; goals and OKRs; knowledge base with reviewed articles and permission-filtered search.
- Acceptance suites for time and workload, dashboards and reports, and content and publishing.

## [0.1.0-mvp] - Phases 1 and 2

### Added
- Initial architecture decision records and design reference.
- Frontend design reference (`design/reference/plan-reference.html`).
- Documentation skeleton: PRD, architecture, ERD, RBAC matrix, workflows, design system, security, deployment, testing, integrations, license review, user and admin guides.
- ADR-001 to ADR-005 (stack, RLS tenant isolation, outbox + BullMQ, Keycloak OIDC, reference project license policy).
- Phase 1 foundation (tasks 1.1 to 1.12):
  - Tenant isolation: PostgreSQL row level security with `FORCE ROW LEVEL SECURITY`, a restricted runtime role and a separate migration role; append-only audit log and transactional outbox.
  - Sign-in through Keycloak (OIDC, authorization code with PKCE), secure session cookies and CSRF protection; the API verifies issuer, audience, signature and expiry and resolves the membership on every request.
  - Multiple organizations per person with an organization switcher; suspension or removal revokes access on the next request.
  - Organization, department, team and member management, with last-owner protection and owner transfer.
  - Scoped custom roles and grants with delegation limited to the granter's own scope; grants, revocations and role changes are audited.
  - Invitations: single use, expiring, bound to the organization and the invited e-mail address, delivered by e-mail (Mailpit locally), with revoke and resend.
  - Permissions engine with a full role by permission by scope matrix, deny by default.
  - Bilingual application shell (English and Arabic with right-to-left layout), light and dark themes, accessible navigation.
  - Test kit (`@plan/testing`): two-organization fixtures, test OIDC issuer, API client and cross-tenant assertion helpers.
  - Phase 1 acceptance suite (`pnpm test:acceptance`) and demo end-to-end journey (`tests/e2e/acceptance`).
  - Audit read API: `GET /audit-logs` (cursor paginated, filterable, restricted to `audit.read`, tenant scoped), used by the acceptance demo to read back role changes.
  - Outbox dispatcher (`apps/worker`): claims due events across tenants (`FOR UPDATE SKIP LOCKED` with a lease), hands them to BullMQ on Valkey, retries with capped exponential backoff and jitter, dead-letters exhausted or permanently failing events, and delivers invitation e-mails idempotently (durable per-tenant ledger). A lost queue job or a crashed worker is recovered by the lease itself, so there is no separate reconcile loop.
  - `plan_worker` database role: the worker connects as its own role (`WORKER_DATABASE_URL`, no BYPASSRLS, not an owner). It alone may call the cross-tenant claim function `plan_outbox_claim` (revoked from `PUBLIC` and from the API's `plan_app`), and it holds only `SELECT, UPDATE` on `outbox_events` and DML on the delivery ledger (`idempotency_keys`). New functions are executable by nobody by default. Existing local databases need `pnpm dev:reset` to create the role.
  - Invitations in the web app: `/invites/:token` preview and accept page, and the "Invite member" dialog on `/organization/members` (role, scope selection for roles that need one, expiry) wired to the invitations API; e-mail addresses are normalized to lowercase at every input boundary.
  - Invitation rate limiting per real visitor: the web server forwards the visitor's address (`x-plan-client-ip`, taken from `x-forwarded-for` with `TRUSTED_PROXY_HOPS` trusted proxies) and the API honours it only on requests that also carry `INTERNAL_PROXY_SECRET`; any other caller is limited by its socket address.
  - `GET /ready` on the API checks PostgreSQL (and Valkey when `VALKEY_URL` is set) and answers 503 with the failing checks when a dependency is down.
  - Full-stack E2E (`node scripts/e2e-stack.mjs`, also the CI job): disposable Postgres, Valkey, Keycloak, SeaweedFS and Mailpit, the API, the worker and PRODUCTION builds of the web app (never `next dev`), real Keycloak sign-in, invitation e-mails read from Mailpit, zero skipped tests allowed.
- Phase 2 work management and governance (tasks 2.1 to 2.14):
  - Projects (lifecycle draft/active/on hold/delivered/archived, archived projects read-only down to the database), phases, milestones, deliverables, built-in and organization templates, project members.
  - Tasks with checklists, assignees, custom fields, subtasks, exact optimistic concurrency (`expectedVersion`), and a task state machine (submit, review, request changes, resubmit, approval, completion) whose submissions are frozen on deliverable versions; material edits after approval reopen the review.
  - Dependencies (finish to start) that can never form a cycle, even under concurrent writes (advisory lock plus trigger), and a timeline/Gantt view; sprints, backlog, risks, change requests and project budgets with exact decimals.
  - Approval engine (`@plan/workflow-engine`): sequential, parallel (all/any/quorum), conditional and delegated paths, escalation timers run by the worker, mandatory rejection reasons, stale-revision protection, frozen policy versions, duplicate-submission and concurrent-decision safety, separation of duties.
  - Files through presigned S3 uploads with ClamAV scanning by the worker (quarantine on detection), comments with mentions and server-side sanitized rich text, activity feeds, notifications (in-app, e-mail, Socket.IO realtime with per-organization rooms, preferences, delivery-failure visibility).
  - Project views (list, board, calendar, saved views), audit viewer with restricted CSV export (audit table shows actor display names), "my workspace", and the executive dashboard.
  - Phase 2 gate: acceptance traceability in `docs/phase-2-acceptance.md`, an end-to-end journey (invite, assign, submit, request changes, resubmit, approve) in English and Arabic on desktop and a 390px phone, the real-API projects E2E, worker readiness including S3 and ClamAV, the generated API reference `docs/api/openapi.json` (`node scripts/openapi.mjs`) and the generated ERD `docs/erd.md` (`node scripts/erd.mjs`), both guarded by drift tests.

### Changed
- Design tokens: every text tone (muted, green, amber, red, blue, teal, and dark-theme muted) now passes WCAG AA 4.5:1 on every surface and tint, in `@plan/ui` and in the design reference, guarded by a token-level test; the per-component workaround in the approvals styles is gone.
- The project overview offers the Budget tab only to people with `project.manage_budget` or `report.read`.
- The worker requires `WORKER_DATABASE_URL` (role `plan_worker`) instead of reusing the API's `DATABASE_URL`.
- Removed the unused `JOB_RECONCILE_INTERVAL_SECONDS` setting: stuck leases are already reclaimed by every outbox poll.
- In production an OIDC issuer must be https, except on loopback (`localhost`, `127.0.0.0/8`, `::1`), so a single-host stack with a local Keycloak can run production builds.
- Repository files are LF everywhere (`.gitattributes`) and `pnpm format:check` passes repo-wide.
