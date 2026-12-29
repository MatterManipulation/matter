# A call's path

A button in a [quark](../glossary.md#quark)'s window, an agent's tool call, and another quark all invoke the same method through one gate in [main](../glossary.md#main). Matter validates every call once before the quark sees it; state watches and lifecycle operations have separate checked paths.

```mermaid
sequenceDiagram
    participant W as A quark's window
    participant A as An agent
    participant M as Matter (main)
    participant Q as The quark's process
    W->>M: call a method
    A->>M: call a tool
    Note over M: the gate
    M->>Q: Invoke
    Q-->>M: the answer, or a coded failure
    M-->>W: the answer
    M-->>A: the answer
```

## Rules

- **One gate (`Router.into`).** Windows, cards, commands, and palette methods (`Router.call`), agent and palette tools (`AgentTools.runTool`), and consumer quarks (`Router.use`) all pass `Router.into`. It rejects calls during shutdown or with non-JSON input, then checks that the quark is running, the installation/revision matches (`QUARK_CHANGED`), a window's run matches (`QUARK_NOT_RUNNING`), the method is declared (`UNKNOWN_METHOD`), the input matches the manifest JSON Schema (`INVALID_INPUT`; `pattern`, `format`, and `multipleOf` stay in the quark's own schema), and the [allowed action](../glossary.md#allowed-action) is on.
- **A [tool](../glossary.md#tool) is its method.** One handler serves windows, agents, and other quarks; every declared allowed action starts off until the person enables it ([Trust](trust.md)). An agent's direct call to an undecided action pauses at the gate on Matter's confirmation card (`askToTurnOn`) bound to the quark identity, tool, and frozen input before retrying the gate.
- **Deadlines and tasks.** Default deadline is 30 s (`QUARK_LIMITS.callMs`), max 1 hour (`callMaxMs`). The deadline wheel pauses while a confirmation [request](../glossary.md#request) waits for the person. An agent tool call waiting for the person, or still running at 30 s (`TASK_AFTER_MS`) on a method declaring a longer deadline, becomes a [task](../glossary.md#task) ([The endpoint](endpoint.md)).
- **No replay when a call may have run.** When a quark stops or crashes under a call, windows and agents get `QUARK_NOT_RUNNING` with `mayHaveRun: true` (consumers get `DEPENDENCY_UNAVAILABLE` with `detail.mayHaveRun`). Agent calls to tools declaring `effect: "read"` get `mayHaveRun: false` and stop-reason wording (`followsStop`)—never claiming nothing changed, since the declaration is unchecked.
- **Run-pinned windows and strict teardown.** Every window call names its port's run so calls crossing a restart never land on the new run. A closed or reloaded port sends nothing and cancels open calls (`ABORTED`). Code continuing after a call ends cannot issue native requests in that call's name (`callWithin` refuses `ABORTED`).
- **Host-stamped caller identity.** Main stamps `StampedAgent` once and sends only `CallAgent` (without internal installation/key) to quarks, forwarding it unchanged across consumer calls. Linked helpers acting for another computer get a per-life `outside` session (`computer:<device>:<tree>:<helper>:<life>`) alongside their stable conversation ID, with `matterAsks: true` only when mode is known to be Asks.
- **Concurrency and size bounds.** Each quark runs at most 64 concurrent calls (`QUARK_CALLS_IN_FLIGHT`); a call holds its slot until its handler actually finishes, even after timeout or cancellation. A page sends at most 48 of its windows' calls to one run at once (`CALLS_AT_ONCE`, `src/renderer/window-port.ts`) and holds the rest back in the order made, so a long list doesn't fill the 64. The endpoint accepts 16 concurrent requests (`MCP_REQUESTS_AT_ONCE`). Answers cap at 4 MB JSON (`resultBytes`) and 64 KB toward agent context (`agentResultBytes`).

## How it fails

| Failure | Error code / detail | What Matter does |
| --- | --- | --- |
| Allowed action off, or undecided for non-agent | `PERMISSION_OFF` | Refuses before the quark sees it. |
| Allowed action undecided for agent's call | Card, then answer; `PERMISSION_OFF` (Keep off/unanswered), `PERMISSION_ASKED` (another card open), `QUARK_CHANGED` | Asks person before dispatching. |
| Quark starting | `QUARKS_STARTING` | Refuses; nothing queued. |
| Quark changed while waiting for resolution/card | `QUARK_CHANGED` | Sends nothing to the new revision/install. |
| Quark stopped/crashed under call, or stale window run | `QUARK_NOT_RUNNING` (`mayHaveRun: true`, or `false` for agent reads); consumers get `DEPENDENCY_UNAVAILABLE` | Never replays ([A quark's life](quark-processes.md#what-a-crash-takes-with-it)). |
| Undeclared method or invalid input | `UNKNOWN_METHOD`, `INVALID_INPUT` | Refuses before the quark sees it. |
| 64 calls already in flight | `QUARK_BUSY` | Refuses; logs held `service.member` counts & oldest age once to `logs/<id>.log` until a slot frees. |
| Handler exceeds deadline | `QUARK_TIMEOUT` | Asks handler to stop; keeps slot until it exits. |
| Caller cancels/closes, or post-end request | `ABORTED` | Sends `Cancel` to interrupt handler. |
| Answer exceeds 4 MB (or 64 KB for agent) | `RESULT_TOO_LARGE` | Drops answer (call already ran). |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Gate, routing & agent tool entry | `src/quark-host/router.ts`, `src/quark-host/agent-tools.ts`, `src/server/host-handlers.ts` |
| Endpoint admission & tasks | `src/quark-host/endpoint.ts`, `src/quark-host/endpoint-access.ts`, `src/quark-host/tasks.ts` |
| Process invocation, limits & failures | `src/quark-host/process-calls.ts`, `src/quark-host/process-protocol.ts`, `src/quark-host/quark-process.ts`, `src/quark-host/failures.ts` |
| Caller identity & mode updates | `src/quark-host/own-agent.ts`, `src/quark-host/agent-address.ts`, `src/quark-host/call-agents.ts` |
| Window port, hooks & cancellation bridge | `src/sdk/window/hooks.ts`, `src/renderer/window-port.ts`, `src/contract/channels.ts`, `src/contract/bridge.ts` |
