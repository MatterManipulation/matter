# Agents and engines

You talk with an agent in a [conversation](../glossary.md#conversation) on the [engine](../glossary.md#engine) you choose and can switch mid-conversation. The engine thinks; Matter owns the [journal](../glossary.md#journal).

```mermaid
sequenceDiagram
    participant W as Matter's page
    participant M as Main
    participant S as The conversation
    participant J as The journal
    participant D as The driver
    participant E as The engine
    W->>M: send the message
    M->>S: deliver it
    S->>J: write it, queued then sending
    S->>D: prompt
    D->>E: in the engine's own protocol
    E-->>D: turn started, text, tool calls
    D-->>S: events, in order
    S->>J: write each record
    S-->>W: the news, through main
    E-->>D: turn ended
    D-->>S: turn-ended
    S->>J: write the turn's end
```

The window reaches the agent only through [main](../glossary.md#main), and the engine reaches Matter's tools only through the [endpoint](../glossary.md#endpoint), like any outside agent.

```mermaid
flowchart TB
    subgraph R["Matter's page"]
        W["The conversation"]
    end
    subgraph M["Main"]
        H["The agent's handle"]
        P["The endpoint, /mcp"]
    end
    subgraph A["The agent process"]
        S["The conversation's session"]
        D["The engine's driver"]
    end
    subgraph E["The engine's process"]
        G["The engine"]
    end
    J[("The journal")]
    W <-->|IPC| H
    H <--> S
    S --> J
    S <--> D
    D <-->|"the engine's protocol"| G
    G -->|"tool calls"| P
```

## Rules

- **Main never runs the agent.** Main forks one on-demand agent process into its own recorded process group (`processes.json`) and kills the whole group on quit or crash. Main buffers `tell` messages until acknowledged, retrying across restarts.
- **One journal per conversation, across every engine.** Messages write as `sending` before the [driver](../glossary.md#driver) prompts. Switching engines marks a handoff and catches the next engine up from the journal.
- **Never resend what ran, or may have.** Unconfirmed messages end `unknown`; cut-off turns end `interrupted`. Only **Send now** replays a steered message that raced Stop ([Turns](agent-turns.md)).
- **One serial [lane](../glossary.md#lane) per conversation.** Engine events, messages, and session transitions run in order, and each turn settles once. Stop acts immediately; card answers skip the lane and write through the journal's own serializer.
- **One driver contract, one permission policy.** Every engine sits behind `EngineDriver` so no engine protocol leaks above it. Permission prompts obey the person's [mode](../glossary.md#mode); approvals, confirmations, and forms wait on trusted cards ([What is trusted, and by whom](trust.md)).
- **Serial engine picks, concurrent process requests.** Picks resolve one at a time (`applied`, `queued`, or `superseded`); the agent process handles requests concurrently so Cancel never waits behind a download.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| Engine fails to start within 60 s (`SETUP_MS`) | Kills what it started; retries on **Try again** or next message. |
| Engine exits mid-turn | Cancels requests immediately, settles the exit behind queued lane events to keep last words, and ends the turn `failed` (or `cancelled` if stopping). |
| Structured turn failure (engine stays ready) | Marks turn `failed` with cause `model`, `signedOut` (marks engine signed out), `noCredit` (OpenCode HTTP 402 — never a usage limit), or `denied` (HTTP 403 or Claude’s `oauth_org_not_allowed`, which keeps sign-in and points to account settings). Classified from structured signals only, except OpenAI's ChatGPT-account model refusal (`REFUSED_FOR_ACCOUNT`). Raw text goes to `_agent.log`. |
| Agent process dies | Fails in-flight calls `AGENT_ENDED`, kills every recorded child, and restarts once every child verifiably exits. Unverifiable or unidentifiable children block restart until Matter restarts (and fail their quark's stop, [a quark's life](quark-processes.md)). Quark agents auto-reopen with backoff up to 3 quick ends (`AGENT_REOPEN_FAILED`). |
| Engine cannot resume native session | Starts a fresh session caught up from the journal (quietly if the old session read nothing). |
| Usage limit or mid-turn quit/update/restart/crash | Runs fallback/reset continuation or **Continue interrupted work** ([Turns](agent-turns.md)). |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Main handle, process group, `tell` buffer, reopen backoff | `src/server/agent.ts`, `src/server/agent/{kept,reopen}.ts` |
| Agent process runtime, delivery, selection, protocol | `src/agent/agent-process.ts`, `src/agent/agent-service.ts`, `src/agent/conversation-delivery.ts`, `src/agent/engine-selection.ts`, `src/agent/protocol.ts` |
| Journal, catch-up, standing model | `src/home/transcript.ts`, `src/agent/catch-up.ts`, `src/renderer/engine-standing.ts` |

Related: [Engines and drivers](agent-engines.md) · [Conversation and session](agent-conversation.md) · [Turns](agent-turns.md) · [Tools, skills, cards and MCP Apps](agent-tools.md) · [Subagents](agent-subagents.md) · [Schedules](agent-schedules.md) · [Timeline](agent-timeline.md) · [Quarks' agents](quark-agents.md)
