# Team operations

For everyday use, [tell Codex what team you want](../README.md#quick-start-on-macos). This reference explains the tools behind those requests. Keep DeepSeek Harness desktop open and signed in. For the optional CLI, run `mise exec -- node dist/cli.js --help`.

## Set up a team

1. Check `list_projects` and the project’s [team folder](install.md#private-data). Use `create_project(project, title)` to register the project if needed.
2. Use `add_persona(project, persona, title, role, session?)`. Supply the exact session ID to adopt an existing chat. Creating a new one sends an initialization prompt and may cost credits.
3. Use `setup_team(project, coordinator_thread)` with the actual Codex chat UUID. It validates distinct session IDs and adapter identities, starts stopped adapters, synchronizes membership, binds **all declared personas** to that chat and requests worker startup. It creates no schedule.
4. After work finishes, use `team_lifecycle` with `stop` to detach the adapters. Harness retains the chats. Peer and scheduling tools need running adapters.

**Changing the coordinator affects future work.** Inspect `list_reporting_bindings` first. Repeating setup with the same UUID preserves identities. For individual changes, use `team_lifecycle` with `start` and `configure_reporting` for the intended persona. Old jobs and reports retain their original session and destination.

Setup leaves a fully running team in place and refuses a partially running one. A failed stage can leave earlier changes in place, including some bindings. Inspect the reported stages, live adapters and saved bindings before retrying.

## Jobs and reports

Connector schedules and DSH Teams background jobs are separate. The default local setup can save schedules, but has no chat destination for timed delivery. Use `submit_job` for background work. The connector’s `busy` and `queueLen` indicators can show idle defaults in local mode. Check actual job status before stopping.

| Goal | Tool |
| --- | --- |
| Wait for one answer | `ask_persona` returns the result directly and saves a local request report. |
| Work in the background | `submit_job` returns a job ID. Use `job_status` for the full input, result or error. |
| Inspect routing and work | `list_reporting_bindings` shows project, persona, session and destination. `list_jobs` lists jobs in admission order with their saved routes and states. |
| Review progress and decisions | `list_reports` shows reports, queue receipts and decision state. |
| Answer a question | Pass the human’s actual answer to `answer_decision` once. It records the answer and schedules one continuation for the original session. |
| Cancel work | `cancel_job` handles pending and running jobs. `cancel_request` targets a bridge request ID. A running job uses its job ID as the request ID. |

The binding and job lists read existing SQLite storage without starting a worker or contacting Harness. An absent database returns empty lists. Unreadable storage raises an error.

Personas use `report_progress` and `ask_decision` through `codex-inbox`. A decision request returns an ID immediately. The persona should end its turn and wait for the human answer. Avoid synchronous waiting cycles between peers.

### Missing or interrupted work

- **Queued** means the Codex CLI accepted the report. Check the destination chat for actual arrival. Never force-send or interrupt a human turn.
- **Uncertain** means the external action may have succeeded. Check the original session, saved job and destination before deciding whether to retry. A timeout does not cancel work.
- **Worker stopped.** There is no login service. Configuring reporting, submitting work or reporting from a persona can start it again. It survives MCP disconnection. [Recovery rules](architecture.md#durable-states-and-failure-boundaries) prevent automatic replay.

## Models and attachments

`persona_models` lists or selects an exact `provider/model` ID. Selection also changes the Harness default. `submit_job` accepts absolute local PNG, JPEG, WebP or GIF paths up to 20 MiB each. The whole HTTP request must fit within 32 MiB, including encoding. Harness and the model may impose tighter limits. Only image input transport was tested.

## Archive a project

To pause work, stop the adapters. To archive **every session** and remove the project registration, follow [guarded cleanup](cleanup.md). It requires a separate human confirmation and preserves files and histories. The CLI cannot bypass approval.
