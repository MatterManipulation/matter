# A quark's life

A [quark](../glossary.md#quark)'s backend runs in a process of its own from the moment it is turned on until it is turned off, changed or fails. Matter may also stop it while nothing uses it (no window, no call, no paced check that tells someone or keeps shared work current with `unseen`, no agent at work) and start it again when next needed, `State.memory` going with it and `stored` staying; today it stops none ([the contract](../quark-contract.md#quark-contract)). When it fails, it fails alone: its windows say why and the rest of Matter goes on.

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

These five phases are a quark's [slot](../glossary.md#slot). Each time through `starting` is a new [run](../glossary.md#run) in a new process.

## Rules

- **Only what changed restarts.** That is the quark itself, and each quark that uses a [provider](../glossary.md#provider-and-consumer) that was installed, removed, turned on or off, or changed what it offers. They all stop first, then start together. Each joins its provider once that provider is ready. A provider that only fails restarts none of them: their calls go through main, which routes each to the provider running now.
- **A failed quark is never restarted in a loop.** It starts again when the person presses **Start again**, on its windows, its page in **Settings → Quarks** or its line in Matter's menu, when an agent asks (`matter_quark_restart`, unasked: it changes nothing the person chose; one its start left failed waits ten seconds before an agent's next start, doubling to five minutes, `QUARK_RESTART_TOO_SOON`), or the next time Matter applies a change to its quarks. An agent turns a quark on or off only on the person's card (`matter_quark_switch`, `src/server/agent-quarks.ts`). No new run starts before the old process's exit is verified.
- **A quark that goes silent is ended.** It beats every 15 s. Main looks every 30 s and fails it at the second look in a row with no beat, which is 60 to 90 s after its last.
- **Work a quark forks for its run fails into its Log.** `Quark.background` runs work in the run's scope, as the quark and never as the call that started it (`src/quark-host/quark-run.ts`). Nothing waits on it, so a failure it doesn't handle is written to the quark's Log and ends only that work.
- **A defect in any of a quark's fibers is in its Log once.** The run's layer gives Effect's `FiberRuntimeMetrics` reference, which Effect reads at every fiber's end and each fork inherits, a listener that writes a fiber that died, with its cause, the first time its defect ends one (`deathsLogged`, `src/quark-host/quark-run.ts`): however it was forked, `Effect.forkScoped`, `forkIn` and `forkDetach` included. Effect keeps no record of whether anyone joins a fiber, so a defect a parent joins is written there too, once; `Quark.background` leaves its defects to it, and a call or start that dies of one already written says so without its cause again (`inLogAlready`). Interrupts and declared failures are not defects.

## Why it is shaped this way

- **Stop and start, never reload in place.** An earlier Matter swapped a quark's code while the old process still ran, with generations, command leases and a hand-over between the two, and every review found bugs in those seams. The plain rule replaced all of it. Cost: an update ends the quark's connections and a terminal's shells ([decision](../decisions.md#a-changed-quark-stops-and-starts)).

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| It crashes or goes silent | "It stopped unexpectedly", with **Start again** | Ends it and all it started: the table under Reference |

The run owns its backend import resolver hook through a scope. Native ESM import is the promise boundary.

The retired confirmation-message broker is removed. Promise-shaped native stand-ins and the old card facade live only in tests.

## Reference

<details id="what-a-crash-takes-with-it">
<summary><b>What a crash takes with it</b></summary>

| What it touches | What happens | What the person or caller gets | What brings it back |
| --- | --- | --- | --- |
| Its process | The slot fails at once, and main ends the process's group | "It stopped unexpectedly". Its log gets `failed: Crashed: …`, or the exit code or signal, with its stack when it has one | **Start again**, or the next change Matter applies |
| Its windows and settings pages | Every watch of the run ends ([Live state](live-state.md)) | "*Title* is unavailable", with **Start again** | They keep their places and draw afresh once it runs |
| A call from a window or an agent | Fails at once, and is never sent again ([A call's path](calls.md)) | `QUARK_NOT_RUNNING`, `mayHaveRun: true` (in the failure's `detail` for a window, at the top of an agent's answer); an agent's read gets `mayHaveRun: false`: that tool only reads, so call it again once it runs | The caller, who checks what it did, or reads again |
| A [task](../glossary.md#task) | Ends `failed`, with that answer, or `declined` when the person had said no ([The endpoint](endpoint.md)) | An agent in Matter is told; an outside agent reads it with `matter_task` | The caller |
| A quark that uses it | Keeps running; its calls to it fail ([Quarks that use each other, and gluons](dependencies-and-gluons.md)) | `DEPENDENCY_UNAVAILABLE`, and the warning "Optional quark failed to start: *Title*" | It joins again once the provider runs and still fits |
| A [gluon](../glossary.md#gluon) others hold | Its row says "*Title* is unavailable", with no button, and its box closes | The holder keeps its reference | Described again once its owner is ready |
| Its commands and PTYs | Each one's group is ended with the process's, a running PTY on macOS and Linux after a hang-up of up to 1 s (`PTY_HANGUP_MS`) | Nothing: the quark that held them is gone | Start again waits for their end |
| A card waiting for the person | Closes unanswered ([What is trusted, and by whom](trust.md)) | The agent is told its question got no answer | — |
| Its own agents | Main closes them and revokes their tokens ([Quarks' agents](quark-agents.md)) | Their tool calls are refused | The quark's next run, as it opens them |
| What is on disk | Its log keeps the failure, and a stored state keeps its last save. Each `processes.json` record goes once its group is gone. | — | A record not verified gone stays for the next start to end |

**If it hangs**, nothing above happens until 60 to 90 s without a beat. Meanwhile each call ends at its deadline with `QUARK_TIMEOUT` and keeps its place among the 64 ([A call's path](calls.md#how-it-fails)). Then main ends it as above, and its log says "The quark stopped responding".

**If Matter itself crashes**, on macOS and Linux each quark's process that still answers stops its run within 5 s and ends its own group, and command gates and PTY helpers end theirs; one stuck in its own code stays. On Windows each job ends with main. The next Matter on that home ends what is left ([What runs where](processes.md#how-it-fails)).

</details>

<details>
<summary><b>More rules a change must keep</b></summary>

- **Restart quarks waits for the exit too.** It is stop all, then start all, in the one host (`QuarkHost.restart`, `src/quark-host/quark-host.ts`), and it starts nothing while a process it stopped hasn't verifiably exited (`heldInstallations`): it answers `PROCESS_STOP_FAILED`, and those quarks' stores are kept.
- **A changed quark stops, then starts.** Matter waits for its process and every command it started to exit, then starts the new package in a new process. Two runs of one quark never overlap.
- The five phases are `QuarkPhase` (`src/quark-host/quark-slot.ts`); each quark's slot holds its phase in a `SubscriptionRef` and takes one start or stop at a time, each uninterruptible. A process that ends unasked moves its slot to failed (its watcher). Starting, a change of the running set, a restart and the host's stop take one lane in turn. The silence watch is `heartbeatWatchdog` in `src/quark-host/process-handle.ts`, with `HEARTBEAT_MS` and `SILENT_MS`.
- **Only the slot holds a quark's process.** Once the slot lets a process go, Matter acts on nothing that process says.
- **While a quark starts, its tools answer `QUARKS_STARTING`.** Nothing is queued for it, and a call it was running is never replayed ([a call's path](calls.md)).
- **Shutdown stops consumers before providers**, skipping waits that form a dependency cycle so a restart still settles, then ends every [group](../glossary.md#group) main owns.

</details>

<details>
<summary><b>More of why it is shaped this way</b></summary>

- **Wait for the exit, don't just send the kill.** The old process's writers must be gone before the new one reads its files, or two processes write one store. Cost: a process that can't be ended keeps its quark from starting again (`PROCESS_STOP_FAILED`).
- **A stop that can't be verified is never asked again.** The kill was sent and its check ran out, so a second ask would report the same. The slot stays held until Matter restarts, and so does the host when every quark restarts. Turned down: Restart quarks starting a fresh host, which ran a second copy of a quark beside the one that might still write. Cost: one stuck process, or one whose check ran out on a loaded machine, keeps every quark from restarting until Matter does ([decision](../decisions.md#a-stop-that-cant-be-verified-holds-its-host)).
- **Main starts every command a quark runs, behind a gate.** A program is recorded before its first instruction, so no crash leaves a process Matter doesn't know about. Turned down: the quark's process spawning its own children. Cost: every command waits at the gate until it is recorded ([decision](../decisions.md#every-process-matter-starts-leads-a-group-that-ends-with-its-owner)).

</details>

<details>
<summary><b>More ways it fails</b></summary>

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| Its `start` throws or takes over 10 s, or its process isn't ready within 30 s | Its windows and **Settings → Quarks** say it couldn't start, in its own words when it gave a coded failure; an install or update whose new revision fails to start reports `QUARK_START_FAILED` with that reason through its install notice | Ends the process. The package stays installed and its data untouched. The failure goes to `<home>/logs/<id>.log`, and the start's own cause and stack to `<id>.quark.log`. |
| It won't stop | "It didn't stop cleanly", still with **Start again** | Keeps the slot and the process's record. Start again starts nothing until that exit is verified. When a removed quark's cleanup fails but its process's exit is verified, its descriptor is dropped and the cleanup error stays in its log. |
| It won't stop as every quark restarts | "A quark didn't stop, so quarks can't start again. Restart Matter." | Keeps the whole host. Restart quarks and every change answer `PROCESS_STOP_FAILED` until Matter restarts, and the next Matter ends what the record names. |
| A command or terminal can't be verified ended while its quark runs | Nothing then; the quark's log has a warning | Keeps the command. The call that ended it answers as it would have, and the quark's next stop reads "It didn't stop cleanly" ([decision](../decisions.md#an-end-matter-couldnt-verify-is-not-the-quarks-bug)). |
| A quark it uses fails | It keeps running, with a warning where the provider was needed | Cuts its line to the provider, and joins it again once the provider runs |

</details>

<details>
<summary><b>Starting a quark</b></summary>

Starts and stops run one at a time per quark, each from the phase the one before left. A quark's `start` has 10 s (`QUARK_LIMITS.activationMs`) and its process 30 s to be ready (`START_MS`). A crash's stack is mapped through the quark's source maps into its log. A stop that can't be verified keeps its slot (`PROCESS_STOP_FAILED`), and its record too when its group's end is what couldn't be verified.

Main forks each enabled quark that has a backend from `quark-process.mjs`, leading a group of its own, recorded (`ownProcess`, `src/owned-process.ts`). The heartbeat and start limits are `HEARTBEAT_MS`, `SILENT_MS` and `START_MS` in `src/quark-host/process-handle.ts`.

A run is a scope (`openQuarkProcess`, `process-handle.ts`): the process, its channel, its watchdog and the requests it makes of main are acquired in it, and its end closes it, or the end of the scope it was opened in does, at once. `ended` is the one record of how it ended: stopped by Matter, died (with what it printed or the stack it reported), or silent. Only a process that has started (`Ready`) takes calls and subscriptions. Its calls (`process-calls.ts`) share the run's one deadline wheel (`deadline-wheel.ts`), which stands a call's deadline still while a card of it, or of a call made within it, is open. The requests it makes of main are `process-natives.ts`, each held by the quark's own name for it where it can stop one. What main gives the host is its ports (`src/quark-host/ports.ts`): the person's cards, a quark's secrets, Matter's agents, web pages, notifications, windows and the palette, each a service the host requires and none optional. Main builds them over its owners (`hostPortsLayer`, `src/server/host-ports.ts`); a host without Matter's app, as in a quark's tests, runs on `HostPorts.layerNone`, which answers each as the host did when main gave it nothing.

Windows keep their places through a restart. They show the quark starting in place of its views and settings pages, which Matter draws afresh once it is up and bound.

`tests/lifecycle-stress.test.ts` holds three recorded traces that once broke it: a crash during an update, a refused start, and a quit during a change.

</details>

<details>
<summary><b>What crosses between main and a running quark</b></summary>

| What | How | Owned by |
| --- | --- | --- |
| Calls | Main → the quark's process (`Invoke`) → its handler, with a deadline and cancellation (`Cancel`) | [A call's path](calls.md) |
| Live state | A `Watch` in the provider's process; frames cross as events | [Live state](live-state.md) |
| Dependencies | A consumer's binding lives in its own process, its transport through main, which checks each call and subscription against what the consumer declared | [Quarks that use each other, and gluons](dependencies-and-gluons.md) |
| Native requests | Carry the process identity checked at the trust boundary. A change to allowed actions reaches the process before any later request. | [Trust](trust.md) |

</details>

<details>
<summary><b>Commands a quark runs</b></summary>

`Processes` is bound for each run by `src/quark-host/processes.ts`. Its scoped acquisitions use `NativeRpcs.Command`. Main strictly parses the shared command union in `process-natives.ts`; the channel fixes the owning quark, and `CommandBroker` keeps admission, groups, records and output bounds.

- **Groups.** Commands (`Processes.command`) run in groups main owns and records before they run.
- **Stopping.** Main ends commands and PTYs before asking the quark to release its scope. Each scope's later end request receives that command's actual end result, including an end still in progress. A verified end writes no warning; a refused end keeps its failure.
- **macOS and Linux.** Main starts each behind a shell gate (`/bin/dash` where there is one). The gate leads the group, waits on a control pipe until main has recorded it, leaves a sleeping watcher that ends the group when that pipe closes (main gone), and becomes the program. Main ends the group, and the program's exit is the command's.
- **Windows.** A launcher holds the command in a Job. The command ends through its launcher, which reaps it before main ends the group.
- **Cost.** The start time comes from the system at once (`proc_pidinfo` through koffi on macOS, `/proc` on Linux), and the group's end from `kill(-group, 0)` before any `ps`. Where the system call can't be used (an x64 Matter on Apple silicon), main asks `ps`.
- **Output.** Reads pull one bounded chunk per request. `CommandExit` waits for completion; no exit event is published. A command that has exited keeps its place among the 32 until the quark has received its exit and read or discarded its output.
- **Limit.** 32 commands per quark at once (`QUARK_LIMITS.commands`).

</details>

<details>
<summary><b>PTYs (terminals)</b></summary>

Each PTY (`Processes.pty`, through the broker's `OwnedPty`) runs in a helper (`pty-host.mjs`), the only process that loads node-pty, in a group main records first.

- **Sessions.** On macOS and Linux the program leads a session. The helper starts it behind a `/bin/sh` gate (echo off, waiting for one line) and says so. Main records the session in `processes.json`, then releases it. No program runs unrecorded, and a stop during startup waits for that handoff.
- **Ending one** signals each member only once `getsid` (koffi on macOS) or `/proc` (Linux) says it is in the session at that moment, which reaches every job's process group. An x64 Matter on Apple silicon falls back to the process group, and misses jobs a shell moved to another. A helper whose main is gone ends the session itself.
- **Output** crosses as base64 with credit: the helper pauses the PTY once it is `PTY_OUTPUT_WINDOW` ahead of the quark's reads, with up to one chunk beyond it.
- **Input** crosses one write at a time, answered once the PTY has taken it, which bounds it.
- **node-pty is patched** (`patches/`): a write says when the PTY took it, and a paused PTY whose program exits keeps its last output on both platforms.
- **Limit.** 32 PTYs per quark (`QUARK_LIMITS.ptys`); protects memory: each helper is about 50 MB besides its program.

</details>

<details>
<summary><b>What a call shows in a conversation</b></summary>

What a call shows (`src/quark-host/cards.ts`, `quark-tools.ts`) goes to its conversation under one ID from its start, each showing in place of the last and in order. A tool whose card declares `running` shows that card from the start, then one with the answer, or `ended`. Any other card shows with its answer. A call that went on as a task shows its end the same way, and its report carries only what didn't show under the call. The engine's driver joins the ID to its call (`UnderCallJoin`) and keeps joining it after the engine is done with the call. [An agent's tools and cards](agent-tools.md) owns how a card is drawn.

</details>

<details>
<summary><b>A window a quark opens itself</b></summary>

A quark's own open (`Windows.open`) names the call it is made in. The process handle refuses one that names no call it is waiting on, and reads who is behind the call for focus. The host checks the place against the running manifest before asking the shell through the same window requests as Matter's window tools (`focus` marks the person's).

</details>

<details>
<summary><b>Logs</b></summary>

- Main's log of a quark, `<home>/logs/<id>.log`, keeps each start, stop and failure, with a crash's stack mapped through its source maps.
- What the quark logs (`Effect.log`) goes to `<id>.quark.log`, 100 entries a second at most.
- One writer (`src/quark-host/quark-log.ts`) appends every log. Each keeps the file it writes and up to five older ones, turning over at about 1 MB.

</details>

<details>
<summary><b>Shutdown and what a crash leaves</b></summary>

Exit checks have [a deadline and one bounded last look](processes.md#rules); an unverified exit fails `PROCESS_STOP_FAILED`, keeping the slot and its record.

`<home>/processes.json` records each process Matter keeps running, and each command a quark runs, by ID and start time, never its command line. The next Matter on that home ends those whose ID still has that start time. On Windows a job ends with its owner.

</details>

<details>
<summary><b>What a quark still needs set up</b></summary>

`Setup.needs` reports run-owned needs. Required secret rows add main-owned needs while unset, even while stopped.

</details>
