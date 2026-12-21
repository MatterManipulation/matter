# Quarks' agents

A [quark](../glossary.md#quark) can run agents of its own (for example, one per project or thread) beside [Matter's agent](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent) on the same [engines](../glossary.md#engine) and sign-ins. Matter keeps one own agent; organising multiple agents is a quark's job.

```mermaid
flowchart TB
    Q["A quark's process"]
    M["Matter (main)"]
    subgraph AP["The agent process"]
        S["QuarkSessions"]
    end
    E["The agent's engine"]
    F["Its files in the home"]
    W["Matter's window"]
    Q -->|"Agents.open, tell"| M
    M -->|"names the installation"| S
    S --> E
    S --> F
    W -->|"answers and mode"| M
```

The quark names only a key; main stamps which [installation](../glossary.md#installation) is asking. The person's approvals and mode changes come from Matter's page, never from the quark's process.

## Rules

- **A quark reaches only its own agents.** Main derives the installation from the quark's RPC channel, never from the request body (`answerAgentsRequest`, `src/server/quark-agents.ts`). Calls coming back from a quark's own agent are stamped by main (`Call.ownAgent`), though handlers trusting their own agents must still verify `caller.kind`.
- **Each agent has its own endpoint token, revoked on stop.** Every quark agent gets a per-`(installation, key)` token on the [endpoint](../glossary.md#endpoint) so its tool calls and [tasks](../glossary.md#task) stay isolated. When the quark's process ends, main closes its agents and revokes their tokens before the quark may start again—even if a child process cannot be verified gone—and drops in-flight requests from that run (`releaseQuarkAgents`, `src/server/host-ports.ts`).
- **Record-addressed delivery prevents cross-life leaks.** A `ConversationAddress` names `{ installation, key, record }` (`src/sdk/conversations.ts`). Cards, pages, schedules, user acts, and task reports target a specific record and are refused with `AGENT_GONE` if the key now holds a newer life (`deliverTo`, `src/agent/quark-sessions.ts`); a quark's own handle addresses by key and reaches the current life.

```mermaid
flowchart TB
    I["A card, a run, an act"]
    R["Agent.toConversation"]
    C{"Same record?"}
    Y["The life it was meant for"]
    N["Refused as AGENT_GONE"]
    I --> R --> C
    C -->|"yes"| Y
    C -->|"no"| N
```

- **Authorship is preserved on send.** Sends resolve once written to the [journal](../glossary.md#journal). Messages from a quark or another agent (`from`) reach the engine marked as theirs. A quark that held the person's first message (such as while creating a worktree) forwards it once per ID via `personMessageSchema` (`src/sdk/agents.ts`) so it stays the person's own message.
- **Lazy journal reads.** `Agents.open` and `Agents.statuses` return agent state and journal sequence without loading transcripts; the journal crosses to the quark only on first `changes` or `read` (100-entry pages), so listing many agents costs no transcript I/O.
- **One shared standing vocabulary.** `agentStandingOf` (`src/sdk/agent-state.ts`) computes a single canonical standing across all surfaces in priority order: `failed`, `approval`, `input`, `setup`, `working`, `connecting`, `waiting` (blocked on helpers, subagents, or background work), `plan` (plan ready); absent means at rest. Only the first three wait on the person (`AGENT_STANDS_ON_PERSON`).
- **Only Matter's page answers approvals or sets mode.** Approvals, confirmations, forms, and [mode](../glossary.md#mode) changes go through `matterAgent.act` from the trusted page ([What is trusted](trust.md)); engine option setters (`setOption`, `switchEngine`) never alter access mode. A quark backend may only call `answerQuestion` for an agent's own question tool inside a handler serving an agent's call (stamped with that caller; the person may still answer first—see [Subagents](agent-subagents.md)).
- **Fixed folder and untrusted-folder `access: "read"`.** An agent's working folder must exist at creation (`AGENT_FOLDER_MISSING`) and cannot change once recorded (`AGENT_DESCRIPTOR_CHANGED`). An agent opened with `access: "read"` starts without its folder's engine configuration across every supported engine, mode change, fork, helper, and side question, and starts no helper on another computer ([What is trusted](trust.md)).
- **Lazy engine lifecycle and clean switches.** An agent's engine starts on work and rests after 10 minutes idle (`REST_MS`), staying awake while background work, live tasks, or helpers run. Engine switches run between turns in the installation's lane, writing a `switch` record so the new engine catches up from the journal ([The conversation and its engine session](agent-conversation.md)). Removing a quark deletes `<home>/agent/quarks/<installation>/` along with its other stores.

## How it fails

| What goes wrong | What the person or quark sees | What Matter does |
| --- | --- | --- |
| Engine not installed or no mode chosen | `needsSetup` or `needsAccess` | Connects automatically once the engine is ready or a mode is chosen. |
| The agent process exits | Conversation reloads | Main reopens each quark agent with exponential backoff (`REOPEN`); after 3 quick exits, stays `AGENT_REOPEN_FAILED` until the quark opens it again. |
| Item targets an older record under the same key | `AGENT_GONE` (or `AGENT_REPLACED` for a schedule) | Refuses delivery. |
| Main doesn't answer a quark request within 30 s | `AGENT_REQUEST_TIMEOUT` | Outcome is unknown. |
| Lazy journal read fails on first `changes` or `read` | That call fails with main's error | Leaves no listener attached; the next call requests the snapshot again. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Quark handle API, lazy reads, status merging | `src/quark-host/agents-service.ts`, `src/sdk/agents.ts`, `src/sdk/agent-state.ts`, `src/sdk/conversations.ts` |
| Main-side routing, token release, reopen backoff | `src/server/quark-agents.ts`, `src/server/host-ports.ts`, `src/server/agent.ts`, `src/server/agent/reopen.ts` |
| Agent-process sessions, standing, record checks | `src/agent/quark-sessions.ts`, `src/agent/engine-session/state.ts`, `src/agent/public-agent.ts` |
| On-disk agent records (`agent.json`) | `src/home/quark-agents.ts` |
