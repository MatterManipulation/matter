# The SDK and the channel

A [quark](../glossary.md#quark)'s author writes against three entries of the SDK: declarations, a backend and a window. Underneath, Matter and each quark's process talk over one channel for every quark, so Matter never loads a quark's code.

```mermaid
flowchart TB
    M["Matter (main)"]
    P["A quark's process"]
    M -->|"QuarkRpcs<br/>Start, Invoke, Describe, Watch, Stop"| P
    P -->|"NativeRpcs<br/>Log, Confirm, Secret, Use"| M
    P -.->|"events<br/>state frames, heartbeats"| M
```

[Main](../glossary.md#main) asks the quark to start, run a method, say a tool's call in one line or follow a [state](../glossary.md#live-state). The quark asks main for what only Matter can do.

## Rules

- **The SDK names every export.** `src/sdk/index.ts`, `backend.ts` and `window.ts` never `export *`, so Matter's own helpers stay out of the [kit](../glossary.md#kit).
- **A member's wire form has one owner:** `wireOf(ref)` (`src/sdk/service.ts`), used by the process, the window and `runQuark`.
- **A tool's input is readable by every engine and the host.** `wire-json-schema.ts` writes homogeneous non-empty arrays with one item schema and a minimum. `validate-tool-json-schema.ts` validates and compiles advertised inputs as both Draft-07 and 2020-12 at build. Package reads and Matter’s own catalog use only the structural walk in `tool-json-schema.ts`; the build and package epoch own dialect validity. Positions that accept the same but are described differently become one item schema without their descriptions (`schema-annotations.ts`). Positional tuples remain available to methods that aren't tools.
- **A state crosses as its value.** The build refuses a state schema with an encoding or anything JSON can't hold (`checkStateSchema`, `src/sdk/build/wire-json-schema.ts`).
- **One Effect per quark's process.** A backend imports the process's copy, and only `HOST_EFFECT_MODULES` (`src/quark-host/host-effect.ts`).
- **Only `channel.ts` knows the transport.** Each envelope is a request and its one answer (`src/quark-host/rpc.ts`). A call ends by `Cancel`, a subscription by `Unwatch`. A call's line (`Describe`) has no call and no deadline of the quark's: main bounds the whole ask, including its caller lookup, to 2 s, and RPC's interrupt ends the describer. Only a timeout after dispatch to the quark gets its slow-description log line. The approval carries its session's endpoint token to main, which resolves the caller as a call would. The same `CallAgents.of` stamp and `ownAgentOf` give the describer only `{ ownAgent }`, the asking key of this installation's own, else `undefined`.
- **One class for an expected failure, in Matter as in a quark.** A `CodedError` class: its tag is its code and it owns its words (`src/sdk/coded-error.ts`). Every boundary knows a coded failure by one mark (`isCodedFailure`) and reads its code, words and detail, never its class.
- **A bug fails its own request alone** (`disableFatalDefects`, `channel.ts`). How many calls run at once is main's to admit.
- **Main decodes a quark's requests strictly:** an unknown key fails it (`onExcessProperty: "error"`, `src/quark-host/process-natives.ts`).
- **The agent behind a call crosses by its schema.** `Invoke` writes it as `callAgentSchema` (`src/sdk/call-agent-schema.ts`), so a key that names no part of it, whose agent it is under which key among them, never reaches a quark's process.
- **A member's name is refused only where its carrier has it.** `refsOf` (`src/sdk/service.ts`) asks the object a member's ref goes on: every object's own names for a service (a member keys plain records from the declaration to the manifest), the key's own for a contract's version. No list is kept, so none can drift from the key it describes.

## Why it is shaped this way

- **Fixed envelopes, the same for every quark.** Quarks are installed while Matter runs, so main can't import their types. Their values ride inside as JSON. Turned down: importing a quark's code into main. Cost: inside main, a quark's values are untyped. ([decision](../decisions.md#main-and-a-quarks-process-speak-in-fixed-envelopes-the-same-for-every-quark))
- **One copy of Effect, shared.** A second copy's services, schemas and failures would be strangers to the host's. Turned down: each quark bundling its own. Cost: a backend uses only the modules on Matter's list. ([decision](../decisions.md#a-quarks-process-runs-one-copy-of-effect-which-its-backend-shares))
- **State frames are one-way messages, in order.** A call that changed a state answers after the change's frame reached main, which pushes the frame to the page before it answers the call. Replaced, and removed: frames their reader acknowledged. Cost: nothing bounds the frames on their way. ([decision](../decisions.md#calls-ride-effect-rpc-live-changes-ride-events))

## How it fails

| What goes wrong | What the caller gets | What Matter does |
| --- | --- | --- |
| A poller's check fails | `checkNow` still receives the failure | Whoever hears it owns its log line: `tell`, else a waiting `checkNow` caller, else the poller, once. An interruption is never logged. |
| A handler fails as its method declares | That failure, as its own class, without its `cause` | Carries its code and fields in one wire form (`failureWire`, `src/sdk/coded-error.ts`), and writes what it wrapped to the quark's log |
| A handler has a bug | `UnexpectedFailure`: "Something went wrong."; drawn for a computer the person isn't at, "Something went wrong on studio.", with Show the log, which shows the quark's own log there | Writes the cause to the quark's log. Other requests go on. |
| A handler is interrupted | `ABORTED` | The caller checks the outcome. |
| The quark's process is gone mid-request | `QUARK_NOT_RUNNING`, with `mayHaveRun: true` in its `detail` (false for an agent's read: its tool declares it changes nothing) | Fails what waits on it ([A call's path](calls.md)) |
| A quark asks main in a shape main doesn't take | `INVALID_INPUT`, or the request's own code | Refuses. A card that can't be shown answers `timeout`. |
| A backend's import hangs while the build reads its declarations | `QUARK_DECLARATION_TIMEOUT`, naming the last module entered | Ends the reader's process group after `READ_MS` (10 s) |

## Reference

<details>
<summary><b>The three entries</b></summary>

| Entry | File | What it holds |
| --- | --- | --- |
| `@matter/sdk` | `src/sdk/index.ts` | Declarations safe anywhere: `defineService`, `defineSettings`, `defineCommands`, `publicInterface`, `CodedError` and Matter's failures, limits |
| `@matter/sdk/backend` | `src/sdk/backend.ts` | `defineQuark`, `implement`, and Matter's parts as Effect services: `State`, `Person`, `Call`, `Quark`, `Agents`, `Copies`, `Forks`, `Shell`, `Gluons`, `Poller`, `Processes`, `Windows`, `Secrets`, `Settings`, `Generate`, `Palette`, `Setup`, `Web` |
| `@matter/sdk/window` | `src/sdk/window.ts` | `defineUi`, `defineViews`, and the hooks over atoms: `useLive`, `useCall`, `useRead`, `useSetting`, `useCommand` |

The `exports` map is `src/sdk/package.json`. The author's view of all three is the [quark contract](../quark-contract.md).

</details>

<details>
<summary><b>How a failure crosses</b></summary>

By how the handler ended (`expectedFailure`, `src/quark-host/settled.ts`):

```mermaid
flowchart TB
    H["A handler ends"]
    D["Declared failure"]
    B["Defect, a bug"]
    I["Interrupted"]
    DC["Its own class<br/>with code and fields"]
    BC["Unexpected failure"]
    IC["ABORTED"]
    L["The quark's log"]
    H --> D --> DC
    H --> B --> BC
    H --> I --> IC
    B --> L
```

A cause that holds a defect counts as a bug, even beside a declared failure. A bug crosses with no code and the words "<what> failed unexpectedly; the quark's log has why." A window or a consumer receives it as `UnexpectedFailure` ("Something went wrong.", `arrivedFailure`, `src/sdk/failures.ts`).

What a failure sends beside its words is its `detail`: its fields, as JSON, without its `cause` and without the fields its class keeps `unsent`. Quarks' `CodedErrorWords` and Matter's `MatterFailureWords` share that option and its implementation; the original instance keeps every field. A caller gets a coded `MatterFailure` with its original words and sent detail if a required unsent field prevents rebuilding the declared class.

A native request in a shape main doesn't take fails `INVALID_INPUT` (`invalid`, `src/quark-host/process-calls.ts`), with three exceptions: `Confirm` answers `{ decision: "timeout" }` for a card that can't be shown, a command request fails `COMMAND_INVALID_REQUEST` and a secret request `SECRET_INVALID_REQUEST`.

</details>

<details>
<summary><b>Matter's own failures</b></summary>

Matter's source makes the class with `matterFailure`, which is `CodedError` marked as Matter's, so a quark's method may fail with one undeclared. Effect code fails with it and promise code throws it.

| A failure | Is made with | For example |
| --- | --- | --- |
| With words of its own | `class X extends matterFailure<X>()(code, { fields, message, guidance, agentGuidance, unsent })`, beside what raises it | `QuarkOff`, `src/quark-host/failures.ts` |
| Of a family worded by a table, its class picked by a code read as it runs | `matterFailures(codes, fields, words)`: a class a code | Git's (`src/installer/git.ts`), the secret store's, a command's |
| That arrived: from another process, a stored record, or another failure raised again | `matterFailureOf({ code, message, … })`, never with a code written out | `failureError`, `src/sdk/errors.ts` |
| Of an engine's driver | The driver's own typed class, worded where it happens; made coded at the agent's edge | `engineFailure`, `src/agent/agent-replies.ts` |

- **Several classes may share a code.** A code is what an agent branches on; a class is one sentence. `QUARK_NOT_RUNNING` has a class for each reason a quark isn't running.
- **`unsent` keeps prose out of the detail.** A field that only makes the sentence (an underlying error's text, a title, a step passed on) is read there, once. Data the caller can use without reading the sentence is sent: an ID, a path, a URL, a count.
- **A call's failure says how far the call got, set where it is raised**, as a field the page reads (`lasting.ts`): `mayHaveRun: true` once the call could have reached its handler (stopped under it or past its time, but for an agent's read, whose tool declares it changes nothing; cut under way, the socket gone after it left, any failure of Matter's out of the handler, `ranInHandler`, and Matter's unexpected failure); `notNow: true` where it surely didn't run and can go later (its computer away, its quark not running now, started again since or between processes, the page's port of that run gone). Anything else of Matter's carries neither: surely not run, and waiting won't change it. Nothing reads a code for this.
- **The quark's process makes its own refusals as they cross** (`crossed`, `src/quark-host/settled.ts`): its handlers answer main in the wire's form.
- **A cause held between two functions is a carrier**, a `Data.TaggedError` nothing reads as a failure: the function that knows what it means fails with a coded class. What a carrier says, for a log or another failure's report, is its `reason`: it has no `message`, so nothing shows it by accident.
- **A reply of Matter's own that isn't the kind asked for is a defect**, never a failure (`answeredOtherwise`, `src/quark-host/matter-tools/main-requests.ts`).

</details>

<details>
<summary><b>The two request groups</b></summary>

Both are in `src/quark-host/rpc.ts`.

| Group | Served by | Requests |
| --- | --- | --- |
| `QuarkRpcs` | the quark's process | `Start`, `Invoke`, `Cancel`, `Watch`, `Unwatch`, `Grants`, `Seen`, `SecretSet`, `AgentsNews`, `WebEvent`, `CallAgentChanged`, `ProviderStates`, `Stop` |
| `NativeRpcs` | main | `Log`, `Confirm`, `QuarkConfirm`, `QuarkConfirmCancel`, `Secret`, `Notify`, `TellAgent`, `Open`, `Palette`, `Setup`, `Generate`, `Command`, `CommandExit`, `Web`, `WebCancel`, `Agents`, `GluonChanged`, `GluonRef`, `Use`, `CancelUse`, `Follow`, `Unfollow` |

A failure crosses as `Failure`: its message, and a coded one's code, guidance, agent guidance and detail. One without a code is a bug. `isFailure` tells a failure the other end answered from the channel itself failing.

`Invoke` answers once the handler has ended, however it ended, and main holds the call's place until then. `Stop` interrupts the run's calls and closes its scope, which drains its writes, then answers how cleanup went.

</details>

<details>
<summary><b>The channel's three lanes</b></summary>

`openChannel` (`src/quark-host/channel.ts`) runs over the IPC channel the process was forked with (`processPort`). Each message is a pair:

| Lane | Carries |
| --- | --- |
| `["c", message]` | A request to the group this end serves |
| `["s", message]` | An answer from the group this end calls |
| `["e", event]` | A one-way fact: a state's frame (`FrameEvent`, `rpc.ts`), a heartbeat, a crash report (`process-protocol.ts`) |

A message that isn't one of the three is dropped, as is an RPC message without a tag: the other end may be a quark's code. Neither protocol supports acknowledgement, since no stream crosses.

</details>

<details>
<summary><b>Inside the quark's process</b></summary>

`src/quark-host/quark-process.ts` runs `start` in the [run](../glossary.md#run)'s scope, with the run's layer: Matter's parts and the quark's own `provide`. Each call's handler runs forked in that scope with its `Call`. Closing the scope as the run stops interrupts what still runs and drains its writes.

`expectedFailure` (`src/quark-host/settled.ts`) maps a handler's end to what crosses (the picture above). It sends a coded failure's fields, never its cause, which it writes to the quark's log instead. The in-process test runner answers by the same function, so a test and Matter agree on what is a bug. An interruption's words are one constant (`INTERRUPTED`, `src/sdk/problems.ts`), which main's answer to a window reads too.

A failure class has one field codec (`failureWire`), excluding its `cause`; the build publishes that shape (`sentFields`). Its `detail` drops `unsent` fields after encoding. A method ref's `errors` rebuilds the class when that detail still has the fields it needs.

The process imports plain shared limits and address formatting (`src/quark-host/agent-address-format.ts`) and leaves native-request validators in main. It never loads the validators to format an address or read a chunk limit. With Zod gone, that keeps two modules out of the quark's process, 5 KB of its 241 KB (esbuild's metafile); what it saves of a quark's start is unmeasured.

</details>

<details>
<summary><b>The shared Effect copy</b></summary>

`HOST_EFFECT_MODULES` (`src/quark-host/host-effect.ts`) are built into `effect/` beside `quark-process.mjs`, a module per name sharing code in chunks (`hostEffectFile`). The process and the quark's backend import them alike. `sharedEffectOnly` (`src/sdk/build/quark-build.ts`) refuses a backend import outside the list with the list in its message.

Loading Effect as its hundreds of separate files took a quark's start from about 110 ms to 310 and its memory up about 30 MiB (`host-effect.ts`), hence the chunks.

The process's own RPC entries export only what the channel uses (`PROCESS_EFFECT_EXPORTS`), so Effect's HTTP, socket and worker transports stay out of every quark's process.

</details>

<details>
<summary><b>Live state's changes</b></summary>

Live state's frames, and the delta engine that makes them, are on [Live state](live-state.md).

</details>

<details>
<summary><b>Node's compile cache</b></summary>

Each quark's process keeps the code it compiled, its own and the shared Effect's, in `<home>/cache/compile` (`NODE_COMPILE_CACHE`, `compileCacheOf`, `src/home/home-path.ts`; trimmed by `src/home/compile-cache.ts`). It flushes the cache (`flushCompileCache`) before answering `Start`, since main ends its process group without Node's normal exit. The server's process keeps its code there too: the shell forks it with `NODE_COMPILE_CACHE` at that folder, Node writes it as the server exits in order. The server takes the variable out of its own environment, so the agent's process and the tools Matter itself starts don't inherit it; a quark's process is given it by name, and what that quark starts (its commands, its terminals) inherits it from the quark ([What runs where](processes.md)).

Node discards an entry whose source or Node version changed. Once the folder passes 64 MiB the host trims it as it starts (`COMPILE_CACHE_MAX_BYTES`, `trimCompileCache`): the entries read longest ago go, down to half that, since each quark revision leaves entries no later start reads, and the quarks in use keep theirs. Where the system records no reads (most Windows disks, a volume mounted so), an entry's age is when it was compiled, so the bundle's own modules go among the first and each quark's next start compiles them again.

</details>

<details>
<summary><b>How the build reads a quark's declarations</b></summary>

`readDeclarationBundle` (`src/sdk/build/declaration-process.ts`) imports the built bundle in a disposable process that leads its own group. `declaration-reader.ts` reads `defineQuark`'s declarations from the default export without running `start`. The bundle's top-level code does run, so a quark does no work at import.

Success, failure and the deadline (`READ_MS`, 10 s) each end that whole group before the build goes on.

The views file is imported in the build's own process (`quark-build.ts`), raced against the same `READ_MS`. Nothing can end a module there that never finishes loading: the build stops waiting and fails `QUARK_DECLARATION_TIMEOUT`, and a views file that blocks the CPU blocks the build.

</details>
