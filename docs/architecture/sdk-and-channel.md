# The SDK and the channel

A [quark](../glossary.md#quark)'s author writes against three SDK entrypoints (`@matter/sdk`, `@matter/sdk/backend`, `@matter/sdk/window`; see the [quark contract](../quark-contract.md)). Underneath, [main](../glossary.md#main) and each quark's process speak one fixed RPC and event channel so main never loads quark code.

```mermaid
flowchart TB
    M["Matter (main)"]
    P["A quark's process"]
    M -->|"QuarkRpcs<br/>Start, Invoke, Describe, Watch, Stop"| P
    P -->|"NativeRpcs<br/>Log, Confirm, Secret, Use"| M
    P -.->|"events<br/>state frames, heartbeats"| M
```

## Rules

- **Named SDK exports and single wire ownership.** `src/sdk/index.ts`, `backend.ts`, and `window.ts` never `export *`, keeping host internals out of the [kit](../glossary.md#kit). `wireOf(ref)` (`src/sdk/service.ts`) is the single owner of member wire names; `refsOf` dynamically checks property collisions against the target object rather than maintaining a blocklist.
- **Portable tool and state schemas.** Tool inputs validate and compile as both JSON Schema Draft-07 and 2020-12 at build (`validate-tool-json-schema.ts`, normalizing homogeneous non-empty arrays; positional tuples stay method-only). State schemas must hold plain JSON with no encodings (`checkStateSchema`).
- **One shared Effect per quark process.** Backends import Effect from the host's pre-chunked `HOST_EFFECT_MODULES` (`src/quark-host/host-effect.ts`, enforced by `sharedEffectOnly` at build) so services, schemas, and failures share identity with the host without bundling duplicate copies or unused transports.
- **Transport isolation and strict wire boundaries.** Only `channel.ts` knows the IPC transport, multiplexing three lanes—`["c", request]`, `["s", response]`, and `["e", event]` (state frames, heartbeats, crash reports)—and dropping malformed frames. Main strictly validates all `NativeRpcs` (`onExcessProperty: "error"`). `Invoke` sends agent identity solely through `callAgentSchema` so internal keys never reach a quark.
- **Non-fatal defects and uniform coded errors.** `disableFatalDefects` confines bugs to their own request. Expected failures use `CodedError` / `matterFailure` (`isCodedFailure`), crossing as `{ code, message, guidance, agentGuidance, detail }` without `cause` (written to the quark's log) or `unsent` prose fields. Call failures carry explicit progress flags (`mayHaveRun`, `notNow`) set where raised (`lasting.ts`), never inferred from error codes.
- **Bounded `Describe` and declaration reads.** Approval descriptions (`Describe`) are bounded to 2 s end-to-end by main and receive only `{ ownAgent }`. Build-time declaration reads (`readDeclarationBundle`) import the backend bundle in a disposable process group bounded to 10 s (`READ_MS`, without running `start`); views are imported in-process against the same 10 s bound.
- **Shared compile cache.** Quark processes and the server share `<home>/cache/compile` (trimmed past 64 MiB on host start). Each quark flushes its cache before answering `Start` since its group is killed without a normal Node exit; the server strips `NODE_COMPILE_CACHE` from its own environment so engines and tools do not inherit it.

## How it fails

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

| Failure | What the caller gets | What Matter does |
| --- | --- | --- |
| Declared handler failure | Its class with code and sent `detail` (falls back to coded `MatterFailure` if an `unsent` required field blocks rebuilding) | Strips `cause` and writes it to the quark's log. |
| Handler bug / defect (even beside a declared failure) | `UnexpectedFailure` ("Something went wrong."; remote computers name the machine) | Writes cause to the quark's log; other requests continue. |
| Handler interrupted | `ABORTED` | Caller checks the outcome. |
| Quark process dies mid-request | `QUARK_NOT_RUNNING` (`mayHaveRun: true`, or `false` for agent reads) | Fails waiting calls ([A call's path](calls.md)). |
| Invalid native request from quark | `INVALID_INPUT` (`Confirm` returns `{ decision: "timeout" }`; commands fail `COMMAND_INVALID_REQUEST`; secrets fail `SECRET_INVALID_REQUEST`) | Refuses at main's boundary. |
| Poller check failure | `checkNow` still receives the failure | Logged once by observer (`tell`, waiting `checkNow`, or poller); interruptions never logged. |
| Backend or views import hangs at build | `QUARK_DECLARATION_TIMEOUT` | Ends declaration reader process group after 10 s (`READ_MS`). |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| SDK entrypoints & package map | `src/sdk/index.ts`, `src/sdk/backend.ts`, `src/sdk/window.ts`, `src/sdk/package.json` |
| Wire names, schemas & declaration reader | `src/sdk/service.ts`, `src/sdk/call-agent-schema.ts`, `src/sdk/build/wire-json-schema.ts`, `src/sdk/build/validate-tool-json-schema.ts`, `src/sdk/build/declaration-process.ts` |
| Coded failures, settling & progress flags | `src/sdk/coded-error.ts`, `src/sdk/failures.ts`, `src/sdk/errors.ts`, `src/quark-host/settled.ts`, `src/sdk/window/lasting.ts` |
| IPC channel, RPC groups & shared Effect | `src/quark-host/channel.ts`, `src/quark-host/rpc.ts`, `src/quark-host/process-natives.ts`, `src/quark-host/quark-process.ts`, `src/quark-host/host-effect.ts` |
| Compile cache | `src/home/home-path.ts`, `src/home/compile-cache.ts` |
