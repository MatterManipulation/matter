# Resource lifecycle

Matter runs as two processes—a Node server (`serverLayer`) and an Electron shell (`shellLayer`)—each one Effect layer graph that starts in dependency order and disposes in reverse. They share only three startup values (door port, desk ticket, startup secret) and the door's socket ([What runs where](processes.md)).

```mermaid
flowchart BT
  H["The home: its format, each file's owner, the process ledger"] --> E["The endpoint listening, the connections and the desk's services, the cards, app documents"]
  E --> K["Kit: the login shell's PATH, then the kit prepared beside the start"]
  K --> S["The set as written, the host's state, the logs, the look"]
  S --> P["The person's: the agent, dictation, notices, schedules"]
  P --> Q["The quark host, over its ports"]
  Q --> C["QuarkChanges, the installer, updates, Matter's own tools"]
  C --> T["Pushes to the window, building again, the start"]
  T --> I["The door: the window's requests and the desk's events, on its socket"]
  I --> R["The quarks and the schedules start"]
  R -. "the three values" .-> D["The shell's desk, connected to the door"]
  D --> W["The window, once the desk has its snapshot, its page loaded last"]
```

## Rules

- **Strict startup order.** Home format and `home.lock` open first; the ledger reaps orphans; login-shell `PATH` loads; kit prepares in the background; the door listens once all handlers mount (enabling Tailscale Serve if Remote access is on, [What is trusted](trust.md)); quarks and schedules start. Only after the server replies with the three startup values does the shell build `shellLayer`, connect its desk, open the window at its saved bounds (`<home>/electron/matter-window.json`), and mark the good start once the first window socket gets its snapshot.
- **Startup feedback, no timeout.** The shell forks the server before Electron is ready, showing "Starting Matter…" after 2 s—or immediately showing the restoring notice on `{ type: "restoring" }`. Quit interrupts startup anytime.
- **The server never waits for a desk.** Shared state syncs via the desk's snapshot; desk-only actions (dialogs, links, web requests) fail immediately with `DESK_UNAVAILABLE`.
- **One dispatch edge.** The shell serves renderer assets from `dist/renderer` over `app://` and forwards `/files/`, `/mcp-apps/`, and dynamic routes to the server's loopback listener with the startup secret. Every socket call passes through `dispatch` (authorization -> schema -> Effect handler); internal causes and defects stay in logs.

```mermaid
flowchart LR
  W["The window's connection, opened by its ticket"] -->|a request| P{"Allowed?"}
  P -->|no| N["NOT_ALLOWED"]
  P -->|yes| D{"Arguments fit?"}
  D -->|no| I["INVALID_INPUT"]
  D -->|yes| H["The handler's Effect, in main's runtime"]
  H -->|succeeds| A["Its answer"]
  H -->|declared failure| C["Code, message, next step"]
  H -->|defect| U["Matter couldn't do that, cause logged"]
  H -->|only interrupted| S["ABORTED"]
```

- **Ordered, bounded shutdown.** First `before-quit` hides all windows and blocks new ones (a second launch queues one reopen unless an installer runs). The shell closes the server channel; the server closes page sockets with 1001 (`QUITTING_CLOSE`), rejects new pages with 503, marks `Agent.quitting`, stops quarks consumers-before-providers (5 s grace each), disables Tailscale Serve, drains in-flight changes and home writes, and exits—bounded at 30 s (`STOP_BOUND`). Only after server exit 0 and shell disposal does the shell verify and open a queued installer; a second Quit after 10 s (`QUIT_STALLED_MS`) kills the server group.
- **Owned child processes & non-blocking dialogs.** `ownProcess` records every child in `processes.json`, ends its process group on scope close, and drops its record only once verified gone. Failure dialogs never use Electron's blocking `showErrorBox` (`src/shell/no-blocking-box.js.grit`), so quits and signals always work.

## Connections, one per client

`Connections` tracks every ticket-admitted socket (one per document for Matter's window). Everything a client owns lives in its connection scope and releases automatically on close.

```mermaid
flowchart LR
  O["A document's socket is let in by its ticket"] --> C["Its connection's scope"]
  C -->|"its socket closing: the next document, its renderer going, the window closing"| E["What is its own ends"]
  E --> N["The next connection starts empty"]
```

- **Per-connection ownership.** Window calls (`MATTER_WINDOW_GONE`), quark state subscriptions, gluon watches, open install reviews, shown pages, and app documents end when that socket closes while other clients' stay intact.
- **Union state, unowned cards.** A quark is on screen while any connection shows it, and in front while a focused connection holds it in front. Confirmation cards outlive disconnects until the caller ends. Pushes declare audience (`to`: everyone vs one connection) in `IPC`.
- **Reconnect by full reload.** Matter's window reloads once on unexpected close after good start (never on `QUITTING_CLOSE`). Paired browsers probe presence, show a non-destructive "Reconnecting" footer, poll via conditional GET while visible, and resync by reloading; `UNPAIRED_CLOSE` (4003) or Matter's `NOT_PAIRED_HEADER` 404 stops retrying.

## How it fails

- **Startup fails or home refused:** Non-blocking "Matter couldn't start" box (with **Get Matter** where a newer Matter helps); disposes partial graph in reverse order; counts as a failed start except `HOME_IN_USE` ([updates](updates.md)).
- **Server dies after window opens:** Shows "Matter stopped working." (**Reopen** / **Quit**); counts as a failed try before good start; never restarts in place.
- **Quit stalls:** Second Quit after 10 s kills server group (skipping installer handoff); server self-exits at 30 s; next start reaps `processes.json`.
- **Quark exceeds 5 s grace or socket drops mid-call:** Overdue quark group is killed and marked failed cleanup; dropped socket interrupts handlers (`ABORTED`) and releases scoped resources.

## Where it lives

- **Server graph & bounded stop:** `src/server/server-process.ts`, `src/server/server-graph.ts`, `src/server/server-start.ts`
- **Shell graph, server child, quit/handoff:** `src/shell/main.ts`, `src/shell/shell-root.ts`, `src/shell/server-child.ts`, `src/shell/end-matter.ts`
- **Desk link, `app://`, window bounds, dialogs:** `src/shell/desk-link.ts`, `src/shell/app-scheme.ts`, `src/shell/window-place.ts`, `src/shell/failure-box.ts`
- **Door connections, sockets, dispatch, handlers:** `src/door/connections.ts`, `src/door/socket.ts`, `src/door/dispatch.ts`, `src/server/*-handlers.ts`
- **Browser reconnect & owned processes:** `src/renderer/come-back.ts`, `src/renderer/startup.ts`, `src/owned-process.ts`
