# A quark's life

A [quark](../glossary.md#quark)'s backend runs in its own process from turn-on until turned off, changed, or failed. (Matter may idle-stop unused quarks per [the contract](../quark-contract.md#quark-contract), dropping `State.memory` while keeping `stored`; today it stops none.) Failures stay isolated.

```mermaid
stateDiagram-v2
    [*] --> off
    off --> starting: turned on, or Matter opens
    starting --> ready: its start answered
    starting --> failed: its start failed
    starting --> off: Matter quits first
    ready --> stopping: changed, turned off, Matter quits
    ready --> failed: crashed or went silent
    stopping --> off: every process of its has exited
    stopping --> failed: it didn't stop cleanly
    failed --> starting: Start again, or the next change
    failed --> off: turned off
```

These five phases are a quark's [slot](../glossary.md#slot); each pass through `starting` creates a new [run](../glossary.md#run) in a new process.

## Rules

- **Stop and start, never reload in place.** Two runs of one quark never overlap. Matter verifies the old process and all its commands/PTYs exited before starting a new run so two processes never write one store.
- **Only what changed restarts.** A change stops and restarts the changed quark plus consumers whose [provider](../glossary.md#provider-and-consumer) was installed, removed, toggled, or changed its contract. Provider crashes restart no consumers (main routes calls dynamically). Shutdown stops consumers before providers, skipping cycles.
- **One transition per slot; one host lane.** Each slot holds `QuarkPhase` in a `SubscriptionRef` and runs one uninterruptible start/stop at a time; once dropped, a process's further messages are ignored. Host starts, changes, restarts, and shutdown serialize on one lane.
- **No automatic restart loops.** Failed quarks restart only on user **Start again**, a host change, or `matter_quark_restart` (backed off 10 s to 5 min via `QUARK_RESTART_TOO_SOON` after start failure). Agent toggles require a confirmation card (`matter_quark_switch`).
- **Startup limits and heartbeat watchdog.** `start` has 10 s (`QUARK_LIMITS.activationMs`); process readiness has 30 s (`START_MS`). Quarks beat every 15 s; main checks every 30 s and fails a silent quark after two missed checks (60–90 s). Starting tools fail `QUARKS_STARTING` with no queueing.
- **Unverified stops hold the slot (or host).** Exit checks follow [the bounded deadline and last look](processes.md#rules). Unverified exits fail `PROCESS_STOP_FAILED`, holding the slot—or the whole host on `QuarkHost.restart`—and keeping the `processes.json` record until Matter restarts.
- **Background work and defects.** `Quark.background` runs in the run's scope (never a caller's context) and logs unhandled failures. A `FiberRuntimeMetrics` listener (`deathsLogged`) logs any fiber defect once regardless of how it was forked.
- **Main gates every command and PTY.** Commands (`Processes.command`, limit 32) start behind a gate so main records their group/Job in `processes.json` before execution. PTYs (`Processes.pty`, limit 32) run in isolated `pty-host.mjs` helpers (recording sessions on macOS/Linux, credit-bounded output). Main ends all commands and PTYs before closing the quark's scope.
- **Window opens and setup needs.** `Windows.open` must name an in-flight call on that run (for focus/caller checks). `Setup.needs` reports run-owned needs; the same store read lists saved secret setting keys in `savedSecretRows` for Settings (values stay out of the descriptor), while only unset required secrets add main-owned needs even while stopped.

## How it fails

| Failure | What happens |
| --- | --- |
| `start` throws, >10 s, or process not ready in 30 s | Process ended, package/data untouched; install/update reports `QUARK_START_FAILED`. Stack mapped through source maps into `<id>.log` / `<id>.quark.log`. |
| Process hangs | Calls time out (`QUARK_TIMEOUT`, holding slots among the 64) until watchdog ends it at 60–90 s ("The quark stopped responding"). |
| Won't stop cleanly | Fails `PROCESS_STOP_FAILED`; holds slot (or whole host on restart) and keeps `processes.json` record until Matter restarts. |
| Command/PTY exit unverified mid-run | Warning logged, command kept; quark's next stop reports "It didn't stop cleanly". |
| Provider fails | Consumer keeps running with warning; line cut and re-bound once provider returns. |
| Matter itself crashes | On macOS/Linux responsive quarks stop within 5 s and kill their groups (gates/PTY helpers end theirs); Windows jobs end with main. Next start cleans leftovers ([What runs where](processes.md#how-it-fails)). |

## What a crash takes with it

| Surface | Effect & recovery |
| --- | --- |
| Process | Slot fails at once, group ended, stack logged. Recovers on **Start again** or next change. |
| Windows & settings | Watches end ([Live state](live-state.md)), show "*Title* is unavailable" with **Start again**; keep places and redraw when ready. |
| In-flight calls | Fail immediately, never replayed ([A call's path](calls.md)): `QUARK_NOT_RUNNING` (`mayHaveRun: true`, or `false` for agent reads); consumers get `DEPENDENCY_UNAVAILABLE`. |
| [Tasks](../glossary.md#task) | End `failed` (or `declined` if person said no) ([The endpoint](endpoint.md)). |
| Consumers & [gluons](../glossary.md#gluon) | Consumers keep running with warning and re-bind on recovery ([Dependencies and gluons](dependencies-and-gluons.md)); gluon rows show unavailable, boxes close, and re-describe when ready. |
| Commands & PTYs | Groups/sessions ended (running PTYs get up to 1 s `PTY_HANGUP_MS` hang-up on macOS/Linux); **Start again** waits for exit. |
| Waiting cards & quark's agents | Cards close unanswered ([Trust](trust.md)); quark's own agents close and tokens revoke ([Quarks' agents](quark-agents.md)). |
| Disk | Logs keep failure; stored state keeps last save; `processes.json` clears once exit is verified. |

## Where it lives

- **Host, slots & runs:** `src/quark-host/quark-host.ts`, `src/quark-host/quark-slot.ts`, `src/quark-host/process-handle.ts`, `src/quark-host/quark-process.ts`, `src/quark-host/quark-run.ts`, `src/owned-process.ts`
- **Calls, deadlines & natives:** `src/quark-host/process-calls.ts`, `src/quark-host/deadline-wheel.ts`, `src/quark-host/process-natives.ts`, `src/quark-host/ports.ts`, `src/server/host-ports.ts`
- **Commands, PTYs & logs:** `src/quark-host/processes.ts`, `src/quark-host/pty-host.ts`, `patches/`, `src/quark-host/cards.ts`, `src/quark-host/quark-tools.ts`, `src/quark-host/quark-log.ts`, `src/server/agent-quarks.ts`
- **Lifecycle stress traces:** `tests/lifecycle-stress.test.ts`
