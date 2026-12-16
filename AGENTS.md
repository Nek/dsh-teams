# DSH teams: implementation guidance

## Primary mental model: write Erlang, express it in TypeScript with Posipaki

This is the user's chosen design model for the TypeScript rewrite. Start by identifying processes, owned state, messages and process lifetimes. Do not start with promise chains or shared mutable service objects and wrap them in actors afterward. Posipaki is a third-party actor runtime; use its actual capabilities, not an assumed Erlang API.

- Each stateful process owns its state. Other processes request changes through messages; they do not reach into its state, share mutable lifecycle records, or mutate it through reflection.
- Model ongoing work as processes. Use parent/child ownership for sessions, admitted jobs, delivery attempts and cancellable operations where those lifetimes exist. Keep stateless transformations, validation and SQL operations as ordinary functions.
- Use messages for commands, results, failures, cancellation and shutdown. Keep a reply recipient alive until the acknowledgement has arrived, even if the main operation completes first. Distinguish an acknowledgement from completion of the underlying work.
- Keep coordination mailboxes responsive. A long native operation belongs at an I/O boundary or in an owned operation process, not in a controller handler that must still accept cancellation or drain commands. Awaiting readiness or short lifecycle operations is not forbidden; understand what the actual runtime serializes.
- Promise APIs belong at external request/response boundaries and native I/O adapters. Do not build a second promise-based lifecycle engine underneath actors. Reflection is available for inspection/integration where appropriate; it is not the default route for business commands or a substitute for mailbox ordering.
- Parents define child-failure and shutdown policy explicitly. Prefer a bounded operation failing and being reported over partial state silently continuing. Do not translate “let it crash” into automatically repeating a DSH prompt, delivering a report twice, losing queued work, or cancelling a human turn.
- Actor ordering is local. It does not make filesystem writes, SQLite transactions or DSH effects atomic. Preserve database transactions and inter-process locks. Validate current native ownership at the actual cancellation boundary: the desktop can change ownership while an actor command is queued.
- Separate graceful drain, local process termination, aborting transport I/O, and cancelling a native DSH turn. None implies the others. Do not describe Posipaki as providing Erlang's VM isolation, preemptive scheduling or forced cancellation of arbitrary JavaScript promises.
- Test message ordering, process ownership, child loss, late acknowledgements, cleanup and durable recovery. Read the pinned runtime implementation when semantics matter; prove behavior with tests rather than relying on actor terminology.

## Scope and invariants

“Our code” means only code developed in this repository. Independently installable tools/libraries are third-party dependencies, including Posipaki, acp-connector, a2a-network, agent-reminders and the official protocol SDKs. Reuse them; do not rewrite their implementations.

Preserve SQLite and its existing durable identities/state semantics; MCP, ACP, authenticated host HTTP and normal Codex queue interfaces; scheduling and peer communication. Preserve the deployed worker's global serial job admission and independent serial report delivery unless the user explicitly changes that requirement.

Preserve existing DSH session identities and histories unless the human explicitly approves a named cleanup plan. Never recreate, merge, rebind or dispose a session as an implementation side effect. DSH owns its agents. The image issue is parked; retain transport contracts and regression coverage without investigating image interpretation.

Write the implementation plan before implementation. Use meaningful behavioral red/green tests and mutation testing; retain failed evidence, report timeouts separately, and review survivors. Keep documentation under `docs/` current. Keep experiments and historical reports outside the release tree. Use atomic commits. A planning request does not authorize live cutover, persona prompts or changes to schedules.

The maintained architecture and checks are documented in `docs/architecture.md` and `docs/maintainers.md#build-and-test`. The pinned third-party retention fix is documented in `docs/maintainers.md#posipaki-retention-patch`.

## Shareable repository

Do not commit private runtime data, conversations, real session IDs or machine-specific paths. Use synthetic fixtures. Run `npm run check:privacy` before sharing; generated logs belong in ignored directories. Preserve sensitive evidence privately outside the repository. Use your own GitHub identity and a no-reply address. Acknowledge AI assistance in the commit body when applicable without naming a provider or model. See `docs/maintainers.md#privacy-and-sharing`.
