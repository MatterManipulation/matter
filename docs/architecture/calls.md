# A call's path

A button in a [quark](../glossary.md#quark)'s window, an agent's tool call and another quark all reach the same method of the quark the same way. Matter checks each call once, in one place, before the quark sees it.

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

Both callers meet at the gate in [main](../glossary.md#main). No call of a method reaches a quark's process around it. Watching a state, and starting or stopping the quark, have checked paths of their own.

A window's call comes over the page's trusted IPC. An agent's comes through the [endpoint](../glossary.md#endpoint), which knows Matter's agents by their tokens and each outside agent by the home's token and its session. Another quark's comes over its own process's channel to main.

## Rules

- **One gate.** Every call of a method passes `Router.into` (`src/quark-host/router.ts`). It checks that the quark is running, that its manifest declares the method, that the input fits the declared shape, and that the method's [allowed action](../glossary.md#allowed-action) is on. Every allowed action a quark declares starts off until the person turns it on ([What is trusted, and by whom](trust.md)). A call that fails a check never reaches the quark. An agent's direct call of an action the person hasn't decided waits there on Matter's own card (`askToTurnOn`), bound to the quark's identity, the tool and a frozen copy of its input: the person's yes turns the action on and sends that bound call through the gate again; Keep off keeps it off until the person turns it on in Settings.
- **A [tool](../glossary.md#tool) is its method.** One handler serves the window, agents and other quarks. A click in the quark's own window is refused like an agent's call until the person turns the action on.
- **Every call has a deadline:** 30 s unless the method declares its own, an hour at most. The clock stops while a [request](../glossary.md#request) the call raised waits for the person.
- **A call that may have run is never sent again.** When a quark stops under a call, a window or an agent gets `QUARK_NOT_RUNNING` with `mayHaveRun: true` (in the failure's `detail` for a window, at the top of an agent's answer). A quark that made the call gets `DEPENDENCY_UNAVAILABLE`, whose `detail.mayHaveRun` says whether the call reached the provider. The caller decides.
- **A read is told its tool only reads.** An agent's call of a tool that declares it only reads (`effect: "read"`, `CallContext`) that its quark stops or crashes under, or that passes its deadline, gets `mayHaveRun: false`, and words that give the tool's declaration as the reason and say what follows: call it again once it is ready after a restart, an update or Restart quarks, nothing to call after a removal (`endedUnder` and `callTimedOut`, `src/quark-host/process-calls.ts`). Nothing checks the declaration, so the words never say nothing changed; and they are chosen as the call ends, before any new process starts, so they never say it is back. Main takes them from what the stop was asked for (`followsStop`, `src/quark-host/failures.ts`; Restart quarks passes `again` into its first stop, `quark-changes.ts`).
- **Who is calling is the host's to say.** Main stamps each call with who is behind it: the person, an agent, another quark.
- **A window's call is for the run its window is bound to.** A window's port names its quark's run with each call and each watch. Main refuses one made for a run the quark has left (`QUARK_NOT_RUNNING`), and a port that is gone sends nothing more and ends the calls it had made.

## Why it is shaped this way

- **The checks live in main, once.** A quark is someone's code, built with whatever kit it was built with, and checks inside each quark would be only as good as that quark. Cost: main keeps every running quark's schemas and compiles them ([decision](../decisions.md#every-call-into-a-quark-passes-one-gate-in-main)).

## How it fails

| What goes wrong | What the caller gets | What Matter does |
| --- | --- | --- |
| The allowed action is off, or undecided for a call that isn't an agent's own | `PERMISSION_OFF` | Refuses. |
| It is undecided for an agent's own call | Matter's card, then the call's answer; `PERMISSION_OFF` for Keep off or no answer, `PERMISSION_ASKED` while another card asks for it, `QUARK_CHANGED` when the quark changed meanwhile | Asks the person before the quark sees anything. |
| The quark stops or crashes under the call | `QUARK_NOT_RUNNING`, `mayHaveRun: true`; for an agent's read, `mayHaveRun: false` and "That tool only reads". A calling quark gets `DEPENDENCY_UNAVAILABLE`. | Never replays it ([A quark's life](quark-processes.md#what-a-crash-takes-with-it)). |

## Reference

<details>
<summary><b>More rules a change must keep</b></summary>

- **A tool call goes to the package it was resolved for.** Finding out who called can wait on Matter's records. The call carries the quark's ID, [installation](../glossary.md#installation) and revision from before that wait, and the gate refuses it when another runs under the ID by then.
- **A quark runs 64 calls at once.** A call keeps its place until its handler has ended, even after its caller left. The first refusal at capacity writes the held `service.member` counts and the oldest call's elapsed milliseconds to Matter's log of that quark (`logs/<id>.log`), without inputs. Another line is written only after a handler frees a place and capacity is reached again; the quark's own log budget cannot drop this trace.
- **Main never loads a quark's code.** Inputs and answers cross as JSON. Main checks an input against the JSON Schema in the quark's manifest and bounds an answer's size; the quark encodes its answers with its own schemas.
| Caller | Entry to the gate |
| --- | --- |
| Window, card, quark command, palette method | `Router.call`, as the person, with the run the page saw (`src/quark-host/router.ts`). A window’s port is `matter.call` (`src/server/host-handlers.ts`); a card uses the run that drew it, which a new run draws again; a quark command uses the run the page sees; a palette method uses the run that published its index. |
| Palette tool | `AgentTools.runTool`, with the run that published the index (`runPicked`, `src/server/host-handlers.ts`). |
| Agent tool | Endpoint → `AgentTools.runTool` (`src/quark-host/agent-tools.ts`). |
| Consumer quark | `Router.use`; `detail.mayHaveRun` says whether the provider received it. |

Every route passes `Router.into`. Calls for a run that has restarted are refused: "<Title> has started again since.".

</details>

<details>
<summary><b>More of why it is shaped this way</b></summary>

- **One handler for the window and for agents.** One handler holds the method's rules for every caller, and an agent can do through tools what the person does in windows. A handler can still read who called and decide by it. Replaced: tools declared apart from the window's methods. Cost: a method's input is a plain JSON shape both can send ([decision](../decisions.md#one-handler-serves-the-window-and-agents)).
- **An interrupted call reports, and nothing retries it.** A stopped process may have sent the email already. Matter can't know, so it says so and leaves the decision to the caller. Cost: a caller sometimes has to check what happened ([decision](../decisions.md#a-changed-quark-stops-and-starts)).
- **A window's call names its run.** A window learns that its quark started again after main does. A call it sent meanwhile, or a late one from a view that left (a file picker answering after a restart), used to reach the run after, which never saw what the view was showing. Turned down: checking in the window alone, which can't see what main already knows. Cost: a call that crosses a restart fails where it used to land ([decision](../decisions.md#a-windows-call-and-watch-name-the-run-they-are-for)).
- **A long call becomes a [task](../glossary.md#task).** A tool call becomes one when it waits for the person, or when its method allows more than 30 s and it is still running at 30 s. Its agent gets the task at once. The call runs on under the same deadline, and nothing holds a connection open meanwhile. Cost: its result comes later, not as the call's answer ([decision](../decisions.md#a-tool-call-that-waits-for-the-person-becomes-a-task)).

</details>

<details>
<summary><b>More ways it fails</b></summary>

| What goes wrong | What the caller gets | What Matter does |
| --- | --- | --- |
| The quark is starting | `QUARKS_STARTING` | Nothing is queued. The caller tries again. |
| The quark was removed, installed again or updated while the tool call waited | `QUARK_CHANGED` | Sends nothing to what runs now ([decision](../decisions.md#a-tool-call-goes-to-the-package-it-was-resolved-for)). |
| The quark started again since the window that calls was drawn | `QUARK_NOT_RUNNING` ("… has started again since") | Refuses before the new run sees it. |
| The method isn't declared, or the input doesn't fit | `UNKNOWN_METHOD`, `INVALID_INPUT` | Refuses before the quark sees it. |
| 64 calls are already running | `QUARK_BUSY` | Refuses this one; logs the held members and oldest age once until a handler frees a place. |
| The handler runs past its deadline | `QUARK_TIMEOUT` | Asks the handler to stop. |

</details>

<details>
<summary><b>From a button to the handler, hop by hop</b></summary>

| Hop | Where |
| --- | --- |
| The component calls `useCall(ref).run(input)` | `src/sdk/window/hooks.ts` |
| The window's [port](../glossary.md#port) sends it | `QuarkWindowPort`, `src/renderer/window-port.ts` |
| The bridge's `call` crosses to main, with the port's run and the view's signal, whose abort cancels it: its handler is interrupted and it answers that it was stopped | `matter.call`, declared in `src/contract/channels.ts` and answered in `src/server/host-handlers.ts`, after the trust check, through `dispatch`; the signal crosses as the frame's `cancel` (`src/contract/bridge.ts`) |
| The gate | `Router.call` → `into`, `src/quark-host/router.ts` |
| The run sends `Invoke` over the process's channel | `invoke` in `src/quark-host/process-calls.ts`, over `openQuarkProcess`'s channel (`process-handle.ts`); `rpc.ts`, `channel.ts` |
| The handler runs, forked in the run's scope | `src/quark-host/quark-process.ts` |

The answer comes back the same way.

</details>

<details>
<summary><b>An agent's tool call</b></summary>

It enters at the [endpoint](../glossary.md#endpoint), which checks the token (`EndpointAccess`, `src/quark-host/endpoint-access.ts`) and takes 16 requests at once (`MCP_REQUESTS_AT_ONCE`, `src/quark-host/endpoint.ts`). `AgentTools.runTool` reads who called, then goes through the same gate. Its answer is shaped for the agent: text as itself, nothing as "Done.", anything else as JSON, with the method's object answer as the structured result when the tool names a [card](../glossary.md#card).

A call that waits for the person becomes a task. So does one still running after 30 s (`TASK_AFTER_MS`, `src/quark-host/tasks.ts`), when its method declares a longer deadline; a call with the default 30 s ends by its deadline instead (`QUARK_TIMEOUT`). [The endpoint](endpoint.md) owns tasks.

</details>

<details>
<summary><b>A call from another quark</b></summary>

A consumer's call goes through main, which checks it against what the consumer declared, then through the gate as the provider's own. It carries the agent behind the outer call unchanged. `DEPENDENCY_UNAVAILABLE`'s `detail.mayHaveRun` says whether the call reached the provider. See [Quarks that use each other, and gluons](dependencies-and-gluons.md).

</details>

<details>
<summary><b>The gate's checks, and the other failures</b></summary>

Before the four checks, `into` refuses a call while the host stops and one whose input isn't JSON. Once it has found the quark running, it refuses a call made for another installation (`QUARK_CHANGED`), then one a window made for a run the quark has left: a quark installed again has started again too, and the first says what happened. Main's check of an input leaves `pattern`, `format` and `multipleOf` to the quark's own schemas, which decode inputs and encode answers. Watching a state, and starting or stopping the quark, don't pass the gate: they have checked paths of their own.

| What goes wrong | What the caller gets | What Matter does |
| --- | --- | --- |
| The input doesn't fit a tool | `INVALID_INPUT`, with the expected shape | Refuses before the quark sees it. |
| A running call asks the person for something under an action that is now off | `PERMISSION_OFF` | Ends that call. |
| The handler ignores its deadline's stop | `QUARK_TIMEOUT` | The call keeps its place among the 64 until the handler ends. |
| The caller goes away (a window closes, an agent cancels) | `ABORTED` | Sends `Cancel`, which interrupts the handler where it can be interrupted. |
| The window's port is gone (the window closed or was reloaded) and its view still calls | `ABORTED` | Sends nothing. Calls it had made are cancelled. |
| The answer is over 4 MB, or over 64 KB as an agent reads it | `RESULT_TOO_LARGE` | Drops the answer. The call ran. |

An agent in Matter is told when its task ends, as a message from Matter, unless it cancelled the task itself or Matter quit. An outside agent asks with `matter_task`.

</details>

<details>
<summary><b>Limits</b></summary>

| Limit | Value | Constant |
| --- | --- | --- |
| A call's deadline | 30 s | `QUARK_LIMITS.callMs` |
| The longest a method may declare | 1 hour | `QUARK_LIMITS.callMaxMs` |
| Calls running in one quark | 64 | `QUARK_CALLS_IN_FLIGHT`, `src/quark-host/process-protocol.ts` |
| Requests at the endpoint | 16 | `MCP_REQUESTS_AT_ONCE`, `src/quark-host/endpoint.ts` |
| A call's answer | 4 MB of JSON | `QUARK_LIMITS.resultBytes` |
| An agent's answer, as it counts toward the agent's context | 64 KB | `QUARK_LIMITS.agentResultBytes` |

</details>

<details>
<summary><b>Who is behind a call</b></summary>

Main stamps an agent’s identity once (`StampedAgent`, `src/quark-host/own-agent.ts`). Quarks receive `CallAgent`: the agent’s identity, owner and mode (a quark's agent by the life of its record and the quark whose it is, with how the person lets it work). Local helpers act under their parent's ID and access; linked helpers running here for another computer get their own `outside` session per open life (`computer:<device>:<tree>:<helper>:<life>`) alongside their stable `conversation` ID (`outside:computer:<device>:<tree>:<helper>`), their own access, `matterAsks: true` only while their mode is known to be Asks (never on a read/plan/unknown, `needsChoice`, or pending-downgrade fallback), and `gone` when their tree closes or their computer is unpaired so each reopened run starts with a fresh task lifetime while keeping tab ownership. Main also keeps its installation and key, which stay out of other quarks’ calls. Consumer calls carry the stamp unchanged. `ownAgentOf` derives whether the receiving quark owns the agent. Replies use the call’s agent ID; main resolves it with `reachableAt` (`src/quark-host/agent-address.ts`). Outside agents cannot be reached this way.

Code that runs on after its call ended makes no request in that call's name: `callWithin` (`src/quark-host/process-calls.ts`) finds no live call, and the request is refused `ABORTED`. The host keeps which quarks each agent called and tells them when its mode changes, once a burst of the agents' news has passed, or when it is gone (`CallAgents`, `src/quark-host/call-agents.ts`).

</details>
