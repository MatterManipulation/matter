# Live state

A [quark](../glossary.md#quark)'s window shows backend state live without polling: after frame 0 (the full JSON value), only delta [operations](../glossary.md#operations) cross. Parameterized, on-demand feeds are [states with an input](#a-state-with-an-input).

```mermaid
sequenceDiagram
    participant W as The quark's window
    participant M as Matter (main)
    participant Q as The quark's process
    W->>M: watch a state, under a name the window made
    M->>Q: Watch
    Q-->>M: frame 0: the whole value
    M-->>W: passed on, unread
    W->>M: call a method
    M->>Q: Invoke
    Q-->>M: frame 1: what changed
    M-->>W: passed on, unread
    Q-->>M: the call's answer
    M-->>W: the answer
```

## Rules

- **Backend is the sole writer; plain JSON only.** Windows never mutate state—they call methods and receive frames. Schemas must hold plain JSON with no encodings (`checkStateSchema`). Objects/arrays patch via the delta engine (`src/state/delta/`, sending containers whole past 4,096 edits or forbidden keys like `__proto__`); primitives replace whole; no-ops send nothing.
- **Schema violations are bugs; stored writes save first.** Schema-rejected writes die as quark bugs leaving state unchanged. `State.stored` serializes writes, validates, writes/fsyncs a temp file, and renames (`writeWhole`) *before* publishing. Older versions are copied and synced (`keepCopy`) before migration replaces them.
- **Strict frame order; no flow control.** Each [watch](../glossary.md#watch) numbers frames from 0, forwarded unread. A mutating call answers after main has its frame, and main pushes the frame first (though both cross to the page separately). Out-of-order or undecodable frames close the watch and lose the quark's UI [binding](../glossary.md#binding)—never patching over a gap. No frame-level ack exists; stalled sockets close past 64 MB unread (`CLIENT_STALLED`).
- **Per-connection naming and validation.** Windows allocate a watch name before asking main (`WATCH_NAME_TAKEN` if duplicate) so early frames match. Main scopes names per connection (`window-watches.ts`), validates running quark, run ID, and declared service (no [allowed action](../glossary.md#allowed-action) check), and drops watches on run or connection end.
- **Port-owned watches, Suspense, and remote reads.** One [port](../glossary.md#port) per run (`windowPort`) shares one watch per state across mounted panes (`QuarkScope`: views, settings, cards, gluons, Controller—a Controller keeps watched states alive for the run). Waiting views hold no listener and wake via `changed()`; Matter's boundary renders first values immediately (avoiding React's 300 ms throttle), while empty windows show "Starting" after 400 ms (`useShownWait`). On remote reconnect (`rebind`), ports re-watch keeping last values; `useEverywhere` shares one watch per computer and holds a visibility lease while shown (`quarkPeers`).
- **Matter's own settings.** Appearance (with theme catalogue), onboarding, profile, and preferences push to every page as whole-record last-write-wins updates, shown optimistically while saving.

## A state with an input

A member declared `{ input, state, errors }` (a follow) exists only while someone reads it (e.g., device logs or terminal output). Its handler returns `{ state, work }` and streams over the same watch protocol.

```mermaid
sequenceDiagram
    participant W as A window reading log { id }
    participant M as Matter (main)
    participant Q as The quark's process
    W->>M: watch log, with its input, under a name the window made
    Note over M: checks the input as a call's
    M->>Q: Watch, with the input
    Note over Q: first reader: the handler runs in a scope of its own; the process counts the run's 64
    Q-->>M: frame 0, then each change, as any state
    M-->>W: passed on, unread
    Note over Q: its work runs; another reader of the input shares it
    W->>M: unwatch: unmounted, another input, closed, reloaded
    M->>Q: Unwatch
    Note over Q: last reader: the scope closes, ending the work and what it acquired
```

- **One instance per input per run.** `runFollows` (Effect `RcMap`) shares one handler per input across readers, counted by the atom registry. Scope registers before opening so early departure interrupts opening and cleans up acquired resources.
- **Strict per-input serialization.** Opening holds the input's lane until release finishes—watch/unwatch/watch in one turn never overlaps handlers. Run shutdown waits for all releases; release defects propagate to the releaser (or log if unobserved).
- **Not a call; limit 64.** No `Call` context, tool, permission, or work deadline (opening has a 30 s deadline and main checks input; forbidden in `publicInterface`). Max 64 active/releasing follows per run (`FOLLOW_LIMIT`).
- **Work exit and in-place errors.** Work returning normally freezes the last value until all readers leave. Only scope-driven stop is silent; declared errors, internal interruption (`ABORTED`), opening/release timeouts (`QUARK_TIMEOUT`), or defects fail in place (`failed` + last value + `again()`) without breaking plain-state bindings.

## How it fails

| Failure | Effect / error code |
| --- | --- |
| Quark stops, restarts, or stale-run watch | Old watches end (`QUARK_NOT_RUNNING`); new run re-watches from frame 0. |
| Stored save fails | `STATE_WRITE_FAILED`; nothing published, last saved value stays. |
| Stored file newer, corrupt, or invalid | Quark alone fails start (`STATE_UNREADABLE`); file untouched. |
| Stored migration fails | Quark alone fails start (`STATE_MIGRATION_FAILED` + backup path; `replaced: true` if only final folder sync failed). |
| Schema violation or mutating primitive | Call dies ("Something went wrong."), logged; nothing saved/published. |
| Unknown state or unlisted setting | View alone fails (`UNKNOWN_STATE`, `NOT_LISTED`) with **Ask Matter to fix it**. |
| Bad or out-of-order frame | Closes watch; loses quark's UI binding ("stopped updating", **Reload**). |
| Client stops reading | Renderer prompts Wait/Reload; WebSocket clients close past 64 MB unread (`CLIENT_STALLED`). |
| Follow error, timeout, or limit | Shown in place with `again()` (`QUARK_TIMEOUT`, `ABORTED`, `FOLLOW_LIMIT`, or declared error). |

## Where it lives

- **Backend state, storage & delta engine:** `src/quark-host/quark-state.ts`, `src/quark-host/state-copy.ts`, `src/sdk/files.ts`, `src/state/delta/record.ts`, `src/state/frames.ts`, `src/sdk/live-frame.ts`
- **Follows (state with input):** `src/quark-host/follows.ts`
- **Host routing, watches & pushes:** `src/quark-host/router.ts`, `src/quark-host/window-watches.ts`, `src/quark-host/quark-states.ts`, `src/server/host-handlers.ts`, `src/server/window-pushes.ts`
- **Window port, hooks, atoms & peers:** `src/renderer/window-port.ts`, `src/renderer/quark-runtime.tsx`, `src/renderer/quark-peers.ts`, `src/sdk/window/hooks.ts`, `src/sdk/window/atoms.ts`, `src/sdk/window/everywhere.tsx`
