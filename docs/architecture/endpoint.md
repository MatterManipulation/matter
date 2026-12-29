# The endpoint

Every agent reaches Matter through one local MCP door, the [endpoint](../glossary.md#endpoint): Matter's agent, [quarks' agents](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent), and outside agents. All share the same [tools](../glossary.md#tool), [allowed actions](../glossary.md#allowed-action), and [requests](../glossary.md#request); helpers, schedules, rendered pages, unsolicited task reports, and `Agents.tell` require a conversation in Matter.

```mermaid
flowchart TB
    MA["Matter's agent"]
    QA["A quark's agent"]
    OA["An outside agent"]
    R["matter mcp"]
    subgraph main["Matter, in main"]
        E["The endpoint, /mcp"]
        MT["Matter's own tools"]
    end
    QT["Every quark's tools"]
    MA -->|"its own token"| E
    QA -->|"a token per agent"| E
    OA -->|"stdio"| R
    R -->|"the home's token<br/>and a session"| E
    E --> MT
    E --> QT
```

Caller identity comes solely from the issued token (plus a server-issued [session](../glossary.md#session) for outside clients); nothing an agent claims about itself counts. Call execution is in [A call's path](calls.md).

## Rules

- **Frozen outside relay contract.** `<home>/bin/matter mcp` (path, subcommand, stdio relay) is frozen across releases because external clients store it in their configs. Without `MATTER_MCP_URL`/`MATTER_MCP_TOKEN`, it re-reads `<home>/mcp.json` and `<home>/mcp-token` per message, reconnects on 404, forwards `tools/list_changed`, and sends `DELETE /mcp` on exit.
- **Loopback-only, authenticated, and bounded.** `/mcp` binds `127.0.0.1`, rejects mismatched `Host`, non-empty `Origin`, or unknown tokens (re-checked after the 1 MiB body), and caps concurrency at 16 (`MATTER_BUSY`; `notifications/cancelled` bypasses the cap). Remote computers' agents never reach `/mcp` directly—they go through `POST /computer/tool` ([What is trusted](trust.md)).
- **Caller identities.** Matter's agent uses an in-memory per-start token; each quark agent uses a per-`(installation, key)` token revoked on stop and bound to its current record (`AGENT_GONE` if replaced); outside clients share `<home>/mcp-token` (0600) with a per-client `Mcp-Session-Id` (≤256 in memory, none across restarts).
- **Strict exclusions and tool gates.** No Matter tool returns secrets, credentials, settings (other than `matter_appearance` reads), or allowed-action states, answers cards/forms, or drives UI input. `matter_secret_request` asks via a card bound to `{ id, installation, revision, key }` and writes directly to the store. Window inspection (`matter_screenshot`, `matter_record`, `matter_window_read`) requires "Let agents see Matter's windows" (checked before/after each step and throughout recording; turning it off or opening a pairing sheet aborts and deletes recordings). `matter_appearance` writes require "Change Matter's look" (checked in the appearance write lane, showing an Undo toast). Destructive/external tools (Git/replacing installs, quark removal/switch, marketplaces, schedules, remote access, computer remove/update) ask on a card first.
- **Live tool lists.** Sessions list Matter's tools plus running quarks' tools, hiding `ownAgents: true` tools and cards from other callers. `GET /mcp` SSE emits `notifications/tools/list_changed` when the effective tool set changes (restarting a quark with identical tools emits nothing, preserving prompt caches).
- **Window requests.** Window tools execute on the trusted main frame (`Windows`, `src/server/window-handlers.ts`) and fail if the page closes or exceeds 10 s.
- **Task isolation and session coupling.** Calls waiting on the person or running past 30 s become in-memory [tasks](../glossary.md#task) scoped to `Tasks` (surviving quark restarts, kept 1 hour / ≤200, lost on crash). Agents see only their own tasks (`UNKNOWN_TASK` for others; outside agents share one task namespace via the home token). An outside call waiting on a card cancels if its session ends. Live tasks mark their Matter conversation Waiting.

```mermaid
stateDiagram-v2
    [*] --> running: longer deadline, past 30 s
    [*] --> waiting: asks the person
    running --> waiting: asks the person
    waiting --> running: answered, or card closes
    running --> done: answers
    running --> failed: fails, or its quark stops
    running --> declined: fails after a no
    running --> cancelled: matter_task_cancel
    waiting --> cancelled: matter_task_cancel
    running --> interrupted: Matter quits
    waiting --> interrupted: Matter quits
```

- **Sandboxed agent-shown pages.** `matter_html_render` (Matter conversations only) serves self-contained HTML at a random `matter-page://<token>/` in a `<webview>` session (`sandbox allow-scripts`, no external fetches, disabled non-proxied WebRTC/UDP, no preload/Node/permissions/downloads; `will-attach-webview` admits only active tokens).

```mermaid
sequenceDiagram
    participant A as An agent in Matter
    participant M as Main
    participant P as The agent process
    participant W as Matter's window
    participant F as The page's frame
    A->>M: matter_html_render
    Note over M: takes the caller's conversation, measures the page
    M->>P: a page record under the turn
    P-->>W: the conversation shows it
    W->>M: matter.pages.show
    M-->>W: a matter-page URL of its own
    W->>F: a webview at that URL
    Note over M,F: main admits it as it attaches
    F-->>W: its height, as it lays out
```

## What an agent is sent

Connection overhead is test-budgeted (`tests/mcp-budget.test.ts`, `tests/matter-tools.test.ts`):

| What | Bound |
| --- | --- |
| Connect instructions (`MATTER_INSTRUCTIONS`, `src/sdk/matter-instructions.ts`) | ≤640 bytes; only what changes an agent's first move (outside agents also get `personLine`; Pi's gate its own word back, `ECHO_HEADER`). |
| Matter tool descriptions | ≤2 sentences and 240 bytes; field semantics live on input schemas. |
| `matter_quark_guide` / `matter_log` | Guide returns index without a topic; log pages newest lines via `before`. |
| Any tool answer or declared failure | ≤64 KB text and ≤4 MB total including media, else `RESULT_TOO_LARGE` (`src/quark-host/answer-size.ts`). |
| Quark skills | Native for Claude, Codex, Pi, and mergeable OpenCode; `matter_skill` otherwise and for outside agents. |

## How it fails

| What goes wrong | What the agent sees | What Matter does |
| --- | --- | --- |
| Matter stopped, starting, quitting, or busy (16 calls) | Relay error, or `MATTER_STARTING` / `MATTER_QUITTING` / `MATTER_BUSY` | Nothing runs; cancellations bypass the concurrency cap. |
| Quarks restarting or failed | `QUARKS_STARTING` / `QUARKS_FAILED` on quark tools | Matter's own tools keep answering. |
| Session forgotten after restart | 404 (handled by relay) | Relay reconnects, emits `tools/list_changed`, and retries once; interrupted calls aren't retried. |
| Foreign task, gone/stopped tool, or window blocked | `UNKNOWN_TASK`, `UNKNOWN_OPERATION`, `QUARK_NOT_RUNNING`, `SCREENSHOT_DISABLED`, `PAIRING_LINK_SHOWN` | Nothing runs; recordings abort and delete on block. |
| Window timeout (10 s), closed, absent, or unreadable | `MATTER_NOT_VISIBLE`, `MATTER_WINDOW_GONE`, `MATTER_WINDOW_NOT_OPEN`, `MATTER_WINDOW_UNREADABLE` | Fails cleanly. |
| Non-local `mcp.json` address | Startup failure (`MCP_CONFIG_UNREADABLE`) | Refuses to bind. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Socket, tokens, sessions, caller identity | `src/quark-host/endpoint-access.ts`, `callers.ts`, `endpoint-streams.ts` |
| HTTP/MCP routes, tool lists, answer size | `src/quark-host/endpoint.ts`, `quark-tools.ts`, `answer-size.ts` |
| Tasks, deadline wheels, Matter tools | `src/quark-host/tasks.ts`, `matter-tools.ts`, `matter-tools/`, `src/sdk/matter-instructions.ts` |
| Stdio relay (`matter mcp`) | `src/sdk/build/mcp-bridge.ts`, `src/server/outside-agents.ts` |
| Windows, recording, secrets, installs, remote access, pages | `src/server/window-handlers.ts`, `window-recording.ts`, `agent-secrets.ts`, `agent-installs.ts`, `agent-computers.ts`, `agent-remote-access.ts`, `src/shell/pages.ts` |
