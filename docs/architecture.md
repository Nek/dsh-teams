# Architecture

Codex calls the `dsh-teams` MCP server to manage persistent DeepSeek Harness (DSH) chats. Each persona can report back through its own `codex-inbox` MCP server. A worker delivers reports from SQLite to the saved Codex chat through `codex queue`.

For tool arguments, see the [coordinator schema](../src/mcp/coordinator-tools.json) and [inbox schema](../src/mcp/inbox-tools.json). For workflows, see [team operations](operations.md).

## Combined app connections

Blue marks this repository’s components, amber marks third-party software and gray marks storage. Solid arrows carry requests or data. Dotted arrows show setup and startup. Repeated app endpoints refer to the same apps. Each persona has its own adapter, ACP shim and scoped MCP tools. All personas share the host extension, worker and database.

```mermaid
%%{init: {"flowchart": {"nodeSpacing": 22, "rankSpacing": 38, "curve": "linear"}, "themeVariables": {"fontSize": "18px"}}}%%
flowchart TB
    C(["Codex app<br/>Third-party"])
    D(["DSH app<br/>Third-party"])

    subgraph COORD["dsh-teams utility · our code"]
        M{{"dsh-teams MCP<br/>Our code"}}
        T["Team CLI<br/>Our code"]
        F[["Team functions<br/>Our code · imported"]]
    end
    subgraph THIRD["acp-connector package · third-party"]
        N{{"a2a-network MCP<br/>Third-party"}}
        R{{"acp-tools MCP<br/>Third-party"}}
        A["Persona adapter<br/>Third-party"]
    end
    subgraph TRANSPORT["DSH integration · our code"]
        S["ACP shim<br/>Our code"]
        H[["dsh-team-host<br/>Our extension"]]
        REG[["Registration<br/>Our extension"]]
    end
    subgraph REPORTING["Reporting utilities · our code"]
        I{{"codex-inbox MCP<br/>Our code"}}
        W["Reporting worker<br/>Our code"]
    end
    DB[("Reporting data<br/>SQLite: third-party<br/>Schema and SQL: our code")]
    subgraph PEER["Peer persona · mixed ownership"]
        PA["Peer adapter<br/>Third-party"]
        PS["Peer ACP shim<br/>Our code"]
    end
    Q["Codex CLI · queue<br/>Third-party"]

    C -->|MCP / stdio| M
    M -->|Function calls| F
    T -->|Function calls| F
    F -->|Host HTTP| H
    M -->|Host HTTP| H
    F -.->|Lifecycle / health| A
    F -.->|Profile / JSON| REG
    REG -.->|Project membership| DSHRESULT(["DSH app · same app<br/>Third-party"])
    A <-->|ACP / stdio| S
    S -->|Host HTTP| H
    H <-->|Extension API| DSHRESULT

    D -->|MCP / stdio| I
    D -->|MCP / stdio| N
    D -->|MCP / stdio| R
    N -->|Peer HTTP API| A
    R -->|Schedule HTTP API| A
    A <-->|A2A / HTTP| PA
    PA <-->|ACP / stdio| PS
    PS -->|Host HTTP| H

    M -->|SQL| DB
    F -->|SQL| DB
    I -->|SQL| DB
    W -->|SQL| DB
    W -->|Host HTTP| H
    F -.->|Start worker| W
    M -.->|Start worker| W
    I -.->|Start worker| W
    W -->|Subprocess| Q
    Q -->|Queued message| CRETURN(["Codex app · same chat<br/>Third-party"])

    classDef ours fill:#dbeafe,stroke:#2563eb,color:#0f172a,stroke-width:2px
    classDef thirdParty fill:#fef3c7,stroke:#b45309,color:#451a03,stroke-width:2px
    classDef data fill:#f1f5f9,stroke:#64748b,color:#0f172a,stroke-width:2px
    class M,T,F,S,H,REG,I,W,PS ours
    class C,D,N,R,A,PA,Q,DSHRESULT,CRETURN thirdParty
    class DB data
```

## How the parts connect

- **Startup.** Codex starts the registered coordinator over stdio. The optional CLI imports the same team functions. A temporary registration extension exchanges JSON files and removes its profile block on completion. The persistent host extension loads from a versioned bundle. Upgrading it requires stopped adapters and reloads only the extension.
- **Prompts.** The coordinator and worker check adapter health and session identity, then call the host over authenticated loopback HTTP. `ask_persona` returns the result on the current call. Background jobs follow the sequence below.
- **Attachment.** The adapter launches the shim over ACP stdio. During session resume the shim adds the scoped inbox to the peer and job server descriptions and calls `/attach`. Harness mounts the tools through its MCP client. The shim accepts ACP model changes via `session/set_config_option` with `configId` set to `model`, or the older `session/set_model`.
- **Peers.** Before launch the stopped team uses the connector’s network store to pair roster members. Each pair shares a signing key. Existing keys survive restarts. Conflicting keys and withdrawn approvals block setup. The `a2a-network` tools list peers and delegate over loopback. Pairing never sends model prompts.
- **Scheduling.** The connector’s `acp-tools` server exposes `jobs`, `list_aliases` and `send_file`. DSH Teams configures no messaging platform. Scheduled prompts require a delivery destination. The reporting worker and its SQLite queue operate independently.

## One background job

The worker runs one job at a time across all projects. A separate serial delivery loop can send progress reports while a job runs. The worker stores a completed result and its completion report in one transaction.

```mermaid
sequenceDiagram
    participant C as Codex
    participant M as dsh-teams
    participant DB as SQLite
    participant W as Worker
    participant D as Host bridge / DSH
    participant I as codex-inbox
    participant Q as codex queue
    C->>M: submit_job(project, persona, text)
    M->>DB: Insert pending job with saved session and chat
    M-->>C: jobId, pending
    W->>DB: Claim oldest pending job
    W->>D: HTTP /prompt, jobId as requestId
    opt Persona reports during execution
        D->>I: MCP report_progress(message)
        I->>DB: Insert scoped outbox report
        I-->>D: reportId, pending
        W->>DB: Independent delivery lane claims report
        W->>Q: Queue message at saved chat UUID
        Q-->>W: Queue receipt
        W->>DB: Save queued state and receipt
        Q-->>C: Ordinary dispatch when eligible
    end
    D-->>W: Correlated result and stop reason
    W->>DB: Save job outcome and completion report atomically
    W->>DB: Delivery lane claims completion report
    W->>Q: Queue completion at saved chat UUID
    Q-->>W: Queue receipt
    W->>DB: Save queued state and receipt
    Q-->>C: Ordinary dispatch when eligible
```

## Durable states and failure boundaries

| Record | Normal path | Other outcomes |
| --- | --- | --- |
| Job | `pending → running → completed` | Pending or running jobs can be cancelled. Failed or interrupted execution becomes `uncertain`. |
| Report | `pending → sending → queued` | Delivery failures and interrupted sends become `uncertain`. A queue receipt confirms CLI acceptance only. |

A POSIX lock ensures a single worker. Each loop claims rows in SQLite admission order. After a crash, an external effect may have succeeded before its acknowledgement was saved. Recovery marks interrupted work uncertain and never automatically repeats it. Codex controls dispatch after queue acceptance.

Each job retains its session and destination even if a binding changes. `answer_decision` records the answer and inserts a continuation for the original session and destination in one transaction.

## Actor ownership

[Posipaki](maintainers.md#posipaki-retention-patch) actors run inside the worker and host JavaScript runtimes.

| Owner | State and messages | Boundary |
| --- | --- | --- |
| Worker parent and its two lane children | Admission, active row, draining and failure. `POLL`, `RESULT`, `DRAIN`, `FAULT` | Finite attempt children await host HTTP or the queue subprocess and report outcomes |
| Host session controllers and request children | Request identity, admission, claimed native turn, result and outstanding acknowledgements | Command/result/cancellation messages coordinate request lifetimes |
| Host operation children | One native asynchronous operation and its outcome | Send `OP` messages when DSH promises settle so the controller stays responsive |

Draining stops new claims and lets admitted work settle. Cancellation targets an exact inbox item or a confirmed running request. The controller rechecks ownership before cancelling and stays alive for late acknowledgements. Acknowledgement and completion are separate events. Neither actor exit nor HTTP timeout cancels a Harness turn.

## Where the code and state live

Paths below are relative to this repository unless marked as project-local.

| Runtime unit | Source we maintain | Built entrypoint / state |
| --- | --- | --- |
| Coordinator MCP | `src/mcp/coordinator.ts`, `server.ts`, `coordinator-tools.json` | `dist/mcp/coordinator.js` |
| Persona inbox MCP | `src/mcp/inbox.ts`, `inbox-tools.json` | `dist/mcp/inbox.js PROJECT PERSONA` |
| Optional operator CLI | `src/cli.ts` | `dist/cli.js` |
| Shared team functions | `src/team/service.ts`, `prompt.ts`, `registration.ts` | Imported by the coordinator, CLI and worker |
| Host installation and client | `src/host/install.ts`, `client.ts` | Immutable `.runtime/host-REVISION/host-plugin.mjs`. The endpoint and token live in `.runtime/desktop-host.json` |
| Host extension and request actors | `src/host/plugin.ts`, `sessions.ts`, `base.ts`, `native.ts` | `dist/host-plugin.mjs`, loaded into DSH |
| ACP shim | `src/host/acp.ts` | `dist/host/acp.js`, one per adapter |
| Guarded cleanup | `src/cleanup/`, `src/host/cleanup.ts` | `dist/cleanup.mjs`, temporary extension with durable plans and fences |
| Temporary registration | `src/host/register.ts` | `dist/register.mjs`, unique temporary copy per operation |
| Worker and launch | `src/worker/main.ts`, `actors.ts`, `launch.ts` | `dist/worker/main.js` with `.runtime/reporting.lock`, `.pid`, `.log` |
| Shared durable storage | `src/reporting/store.ts` | `.runtime/reporting.sqlite3` holds bindings, jobs, outbox, cleanup fences |
| Persona configuration | Generated and preserved by team/setup code | Project-local `.dsh-team/team.json` or [existing legacy manifest](install.md#private-data), persona `host-client.json`, `acp-connector.jsonc`, `session.json` |
| Third-party adapter state | Managed by `acp-connector` | Persona `.acp-connector/state.json` stores the session ID, job schedules, aliases, peer keys and task history |

## Desktop API compatibility

The bridge selects the available desktop APIs at runtime. A persona keeps the same Harness session ID across both versions. Titles are display labels.

| Operation | Earlier desktop | Harness 0.3 |
| --- | --- | --- |
| Check the project folder on attachment | `sessionController.inspect(id).meta.cwd` | `sessionQuery.readTitleSnapshot(id).session.cwd` |
| Read history for registration and guarded cleanup | `sessionController.inspect(id)` | `sessionQuery.readSession(id)` |
| Read the current title for those operations | `sessionProjectionCache.coldSnapshot(...)` | `sessionController.projections({sessionId}, signal)` |
| Find the session row for the sidebar | `sessionController.listState.list(signal)` | `sessionController.list({}, signal).items` |
| List available models | `sessionController.modelCatalog()` | `modelController.catalog()` |

On 0.3 the bridge gets `sessionQuery` and `modelController` through `ctx.get`. It requires a sequenced projection for registration and cleanup. Cleanup still checks the full history for changes since approval. A title alone cannot establish identity or prove that a conversation stayed unchanged.

Live checks on 0.3.0-rc.3 covered attachment, model discovery, session reads and detachment. The registration check simulated membership changes and sidebar notifications. These checks sent no prompts and did not exercise archival or report delivery.

[Guarded cleanup](cleanup.md#recovery-and-compatibility) also relies on internal registry methods. Revalidate them after desktop changes. The verified return path uses the Codex CLI and a Codex chat. Delivery into a separate ChatGPT desktop chat remains unverified.
