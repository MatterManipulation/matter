# What runs where

Matter is one app on screen and several processes underneath. Each [quark](../glossary.md#quark)'s backend runs in its own process so hangs or crashes stay isolated. Matter's server mediates everything in the middle; Electron's main process holds the desktop shell and connects to the server as a client.

```mermaid
flowchart TB
    subgraph page["Matter's page (the renderer)"]
        shell["Matter's shell"]
        ui["Each quark's windows"]
    end
    desk["Matter's shell (Electron's main):<br/>the window and the desktop"]
    main["Matter's server:<br/>the host and the endpoint"]
    q1["A quark's process"]
    q2["Another quark's process"]
    agent["The agent process"]
    engine["An engine"]
    outside["An outside agent"]
    page <-->|"the door's socket"| main
    desk <-->|"its desk, on the door's socket"| main
    desk -->|"forks, Node's channel"| main
    main <-->|"RPC"| q1
    main <-->|"RPC"| q2
    main <-->|"IPC"| agent
    agent --> engine
    engine -->|"endpoint"| main
    outside -->|"endpoint"| main
```

## Rules

- **Server runs no quark code and imports nothing from Electron.** Each quark runs in its own Node process over a fixed protocol (isolating hangs/crashes, not untrusted code; see [trust](trust.md)). All calls, watches, and dependencies pass through the [host](../glossary.md#host), which runs on plain Node. The shell imports only the contract (`tests/contract-imports.test.ts`).
- **One renderer, no Node access.** Every quark's UI renders in Matter's single page sharing one React and `@matter/ui` import map, with no Node access.
- **One [endpoint](../glossary.md#endpoint) for every agent.** Matter's agents, [quarks' agents](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent), and outside agents share one endpoint, permission gate, and confirmation path.
- **The server's life is the shell's.** The shell forks the server on Node's IPC channel; channel close is the server's sole stop signal (no auto-restart). Clean quits and shell crashes share one 30 s bounded stop (`STOP_BOUND`).
- **Every managed process leads its own [group](../glossary.md#group).** Quarks, the agent process, engines, and quark commands each lead a process group (macOS/Linux) or Job Object (Windows) and are recorded in `<home>/processes.json` by PID and start/creation time before running. Exit checks allow 5 s plus one 2 s final check; unverified exits keep their record.
- **Startup cleanup never kills on a guess.** Next start ends a recorded process only if its PID still runs since its recorded start time—never by group/session ID once its leader is gone, and never treating a refused lookup as exited. Detached background programs (`&`, `nohup`, `setsid`) are unrecorded on macOS/Linux; Windows Job Objects forbid breakaway.

## The page and main

- **One WebSocket door (`127.0.0.1`), two typed contracts.** Frames are compressed binary CBOR. Page calls, reads, and pushes live in `IPC` (`src/contract/channels.ts`) behind `dispatch`; desktop-only services (choosers, open/show, window state, updates, attention, web surfaces, dictation) live in `DESK` (`src/contract/desk.ts`) over the shell's single `desk` socket.
- **Desktop vs. device scope.** Each `IPC` entry declares server, device, or desktop scope. Remote/paired connections are refused `ON_THE_COMPUTER` before argument parsing and run device-local acts in the browser (`onThisDevice`).
- **Single-use window tickets; cookies for paired browsers.** Preload calls the one remaining Electron IPC (`matter:ticket`) once at load; the shell verifies `trustedSender` on the main frame, fetches a one-shot ticket from the server, and hands the page a single promise (`AppStart`) so quark UI cannot mint another. Paired browsers use session cookies bound to their pairing origin ([trust](trust.md)); `/computers/<id>/...` routes proxy to remote computers.
- **Fixed ports and Tailscale keep-alive.** `door.json` preserves the listener port and never changes the original pairing port (origin check). HTTP keep-alive is 95 s—longer than Tailscale Serve's 90 s—avoiding 502s on idle forwards.
- **Contract-hash check, snapshot, and limits.** Connect checks the contract hash, closing mismatches with `BUILD_CLOSE` (`MATTER_BUILD_MISMATCH`) before any snapshot. Matching clients receive one initial snapshot (table shape + read values) before pushes. Stalled clients (>64 MB unread) close `CLIENT_STALLED`; visible paired pages silent for 60 s close `CLIENT_SILENT`; a device's message still coming in on a slow uplink counts as life in both directions (its page is sent a frame every 2 s, which the page's own 15 s limit in `come-back.ts` needs), a ping or pong alone never as being on screen; unpaired devices close `UNPAIRED_CLOSE` (4003); shutdown closes `1001` (`QUITTING_CLOSE`).

## How it fails

```mermaid
flowchart LR
    R["A recorded process"] --> L{"What has its ID now?"}
    L -->|"it, running since its recorded start"| E["Ended as its record says: the process, its group or its session"]
    E -->|"its end can't be verified"| S["Its record kept"]
    L -->|"another process, or none"| F["Left; its record forgotten"]
    L -->|"can't be told"| K["Left; its record kept"]
```

| Failure | What happens |
| --- | --- |
| Quark crashes or hangs | Windows show unavailable; ends its group and commands, fails open calls ([A quark's life](quark-processes.md#what-a-crash-takes-with-it)). |
| Agent process ends | Conversation reports stopped; ends recorded processes, restarts on next request ([agents](agent.md)). |
| Server exits unexpectedly | Shell logs last 4,000 chars of stderr and shows error / Reopen dialog. On macOS/Linux responsive quarks stop within 5 s and end their groups; Windows jobs end with server. Next start cleans leftovers. |
| Shell crashes or is killed | Channel close triggers ordered server stop (30 s bound) on macOS/Linux; Windows job ends server with shell. |
| Headless server (no desk) | Desk calls fail `DESK_UNAVAILABLE`, updates do not run, cards wait. |
| Unreadable recorded PID | Ends nothing, keeps record in `processes.json`, logs it. |

## Where it lives

- **Shell & server child:** `src/shell/main.ts`, `src/shell/shell-root.ts`, `src/shell/server-child.ts`, `src/shell/app-scheme.ts`, `src/shell/electron-desks.ts`, `src/shell/trust.ts`, `src/shell/matter-window.ts`
- **Server boot & routes:** `src/server/server-process.ts`, `src/server/server-start.ts`, `src/server/server-graph.ts`, `src/server/served-routes.ts`, `src/server/window-door.ts`, `src/server/computers.ts`
- **Door, contracts & desk RPC:** `src/contract/channels.ts`, `src/contract/desk.ts`, `src/contract/frames.ts`, `src/contract/start.ts`, `src/door/dispatch.ts`, `src/door/socket.ts`, `src/door/connections.ts`, `src/door/desk.ts`, `src/door/ticket.ts`, `src/door/session.ts`
- **Process groups & cleanup:** `src/process-group.ts`, `src/proc-stat.ts`, `src/job-objects.ts`, `src/home/processes.ts`, `src/home/door-ports.ts`, `src/agent/process-tree.ts`
- **Renderer & child processes:** `src/renderer/main.tsx`, `src/renderer/App.tsx`, `src/renderer/connect.ts`, `src/renderer/device-acts.ts`, `scripts/build-steps.mjs`, `src/quark-host/quark-process.ts`, `src/agent/protocol.ts`, `src/dictation/engine-process.ts`
