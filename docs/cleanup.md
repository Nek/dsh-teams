# Archive a project

Use this only to retire **the entire project** in DeepSeek Harness. To pause work, [stop the adapters](operations.md#set-up-a-team) instead.

Archival keeps project files, conversation histories, historical jobs and reports. It removes the Harness project registration and future reporting bindings, archives the sessions and moves any team configuration, including saved schedules, to `.dsh-team.retired-<plan UUID>`. Archived sessions cannot do normal model work. **There is no automatic restore.**

## Approval flow

1. Inspect outstanding jobs, reports, unanswered decisions and uncertain outcomes. Resolve them without discarding evidence. Stop the project’s adapters with `team_lifecycle`. Avoid making changes in Harness during cleanup.
2. Run `prepare_project_cleanup(project)`. The plan lasts ten minutes and makes no archival changes. Review the project path, title and ID, every session name and ID, reporting destinations and retirement path with the human.
3. Drain the shared reporting worker before execution. Verify the process identity before signalling it with SIGTERM or SIGINT. Wait for its lock to be released. Cleanup refuses a running worker and never stops one itself.
4. Run `execute_project_cleanup(plan_id)`. The human must personally type `ARCHIVE <plan UUID>` in the MCP form after reviewing the targets, effects and expiry. A chat reply or approval click alone is insufficient. Never automate this confirmation. There is no tool argument or CLI fallback. Clients without form support must refuse.
5. Read `project_cleanup_status(plan_id)`. Each plan permits at most one attempt. A decline, cancellation, wrong phrase, expiry, concurrent execution, changed snapshot or active work blocks execution. A new attempt requires a new plan and approval.

## Recovery and compatibility

The service rechecks the approved snapshot under locks and writes a persistent SQLite fence before archiving. The fence blocks project use, new work, bindings and decision continuations. If execution becomes `uncertain`, some sessions may already be archived. Keep the fence and inspect both the plan and Harness state. Never retry automatically.

After a Harness upgrade, revalidate [the native cleanup code](../src/host/cleanup.ts). It calls `archiveSession` without forcing activity to stop, then checks membership and history inside the registry queue before removal. Missing `enqueueOperation` or `deleteKnown` blocks archival. The queue cannot prevent every concurrent change in Harness. The approval flow depends on a trusted MCP client.
