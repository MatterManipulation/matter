# Agents and engines

You talk with an agent in a [conversation](../glossary.md#conversation). It runs on the [engine](../glossary.md#engine) you pick and can change mid-conversation. The engine does the thinking, and Matter keeps what was said.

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

The [journal](../glossary.md#journal) holds the message before the engine hears it, and each [turn](../glossary.md#turn)'s work as it comes.

## Rules

- **The journal is Matter's.** One file per conversation holds every engine's work, and each message is in it as `sending` before the [driver](../glossary.md#driver) prompts.
- **Matter never sends again what ran, or may have.** A message the engine never confirmed ends `unknown`, a cut-off turn `interrupted`. The one exception is Send now: a message the engine took, or may have taken, between the press and the stop is sent again to start the next turn, so the agent may see it twice ([Turns](agent-turns.md)).
- **A conversation does one step at a time, in one [lane](../glossary.md#lane):** the engine's events, every message and the session's own steps, in order. Stop acts at once. The person's answer on a [request](../glossary.md#request)'s card skips the lane and writes straight to the journal, which orders its own writes.

## Why it is shaped this way

- **One journal, whichever engine runs it.** Switching engines used to keep two conversations. Now a switch marks where the next engine took over. Cost: that engine catches up only on the latest messages that fit in 120,000 characters, given to it oldest first. ([decision](../decisions.md#a-conversation-has-one-journal-whichever-engine-runs-it))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| The engine doesn't start within 60 s | Why, with Try again | Ends what it started. Try again or the next message retries. |
| The engine ends mid-turn | "Claude stopped unexpectedly", once: on the turn it ended, or as a note when none ran | Writes the turn failed, or cancelled if it was being stopped. Its requests end at once, but its end settles in the lane behind what it said before it, so its last words are kept and a turn it ended itself keeps its own end (`engineEnded`, `src/agent/engine-session/connection.ts`). |
| The model fails the turn, the engine running on | "The model didn't answer. Choose another model, or send again" | Writes the turn failed; the engine stays ready. Each driver says a failure is the model's only from the engine's structured signal (`TurnEnd.model`, its words `TurnEnd.said`): Pi's failed answer, Codex's codes for a model it couldn't reach, OpenCode's `provider.*` failures, Claude Code's `server_error` and `model_not_found` (without its words, which are the API's raw text). One exception: OpenAI's refusal of a model for a ChatGPT account, which Codex gives no code, is read from OpenAI's words (`REFUSED_FOR_ACCOUNT`, `src/agent/drivers/codex-items.ts`, fixtured in `tests/turn-failure-words.test.ts`); see the row below |
| The engine reports its sign-in failed | "Pi needs you to sign in again. Sign in to Pi, or pick another agent"; the engine reads as needing a sign-in everywhere it is shown (`identity` signed out) | Writes the turn failed (`signedOut`), from the engine's structured signal: Claude Code's `authentication_failed`, Codex's `unauthorized`, OpenCode's `provider.auth`, and for Pi Matter's gate, which resolves the run's sign-in as it starts and reads Pi's own code for one it can't renew (`oauth`); Pi's turn stream carries only its words. Until a turn asks, Pi can read as ready: Matter asks who it runs as offline |
| The model's provider has no credit left (OpenCode's HTTP 402) | "The model's provider says your account there has no credit left. Add credit on that provider's site, or choose another model" | Writes the turn failed (`noCredit`), never a usage limit: nothing continues at a reset. |
| The account isn't offered the model (OpenAI's refusal of a model for a ChatGPT account, through Codex) | "This model isn't offered for your account. Choose another model" | Writes the turn failed (`denied` and `model`); what OpenAI said goes to the log. Codex has no code for it, so a heuristic over OpenAI's words is the sign (`REFUSED_FOR_ACCOUNT`, `src/agent/drivers/codex-items.ts`); a change in those words brings back Codex's own. |
| The account may not do this (Claude's HTTP 403) | "Your Claude account isn't allowed to do this. Choose another model, or ask whoever manages the account" | Writes the turn failed (`denied`); the engine stays signed in, and what Claude said goes to the log. |
| The engine fails the turn for no reason it names, running on | "Claude couldn't finish this turn" | Writes the turn failed; what the engine said goes to the log. |
| The agent process dies | A call to the agent process on its way fails `AGENT_ENDED` | Ends every process it recorded, and starts again on the next call to it, once those have verifiably exited. |

## Reference

<details>
<summary><b>More rules a change must keep</b></summary>

- **A turn settles once,** by answer, Stop, failure, the connection's end or Matter quitting (`makeTurns`).
- **An engine's own permission prompts follow the [mode](../glossary.md#mode) the person chose** (`policy`, `src/agent/engine-session.ts`). Approvals, confirmations and forms wait for a card, answered only in Matter's page ([What is trusted, and by whom](trust.md)). A quark may answer its own agent's question as the calling agent (`QuarkAgent.answerQuestion`); a helper's caller may answer its question too.
- **Main never runs the agent.** It forks the agent process into a group of its own and ends every process under it (`src/server/agent.ts`).

</details>

<details>
<summary><b>More of why it is shaped this way</b></summary>

- **Each engine through its own interface.** ACP adapters hid Claude's and Codex's thinking, subagents, compaction and limits. Each engine has a driver of one contract (`src/agent/drivers/engine.ts`), and tests drive a fake one. Cost: a driver per engine, tracking its protocol. ([decision](../decisions.md#each-engine-runs-through-its-own-interface))

</details>

<details>
<summary><b>Where the rules above live in the code</b></summary>

| Rule or limit | In the code |
| --- | --- |
| The journal, one file per conversation | `transcript.jsonl`, `src/home/transcript.ts` |
| A message written as `sending` before the driver prompts | `Turns`, `src/agent/turns.ts` |
| Unconfirmed messages end `unknown`, cut-off turns `interrupted` | `Transcript.open` |
| Send now's message sent again | `sendNext`, `src/agent/turns/steering.ts` |
| The lane | `src/agent/engine-session/state.ts` |
| The journal's own order of writes | `src/agent/engine-session/journal.ts` |
| Catch-up after a switch, 120,000 characters | `CATCH_UP_CHARS`, `src/agent/catch-up.ts` |
| An engine's start, 60 s | `SETUP_MS`, `src/agent/engine-session.ts` |

</details>

<details>
<summary><b>More ways it fails</b></summary>

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| A program an agent process ran can't be verified gone, its whole group included, or can't be identified at all | "A program Matter's agents ran didn't stop, so they can't start again. Restart Matter." | Starts no agent process, and keeps that program's record for the next Matter, which ends it only if it sees that program itself running. One it can't identify at its first look in the end is sent no signal in that end, whatever a later look says, and fails the end at once; a group whose leader was already gone at that look is sent none either, only waited for. One whose record couldn't be saved in the first place is only held until Matter quits. The stop of the quark whose agent ran it fails too ([a quark's life](quark-processes.md)). |
| The engine can't take its session up again | "couldn't pick up its earlier session", if that session had read any of the conversation | Starts a new one, caught up from the journal. |
| A usage limit | "Limit reached", and its reset | A fallback model takes over, or it continues at the reset, or waits ([Turns](agent-turns.md)). |
| Matter or a quark quits, updates, restarts, or crashes mid-turn | The turn reads interrupted with why (e.g. "Matter updated", "Code restarted", "Matter stopped unexpectedly") and a Settings link | Honors **Settings → Agent → Advanced → Continue interrupted work** (**Always**, **Updates & restarts**, or **Ask first**): auto-reopens interrupted quark agents and carries them on, or holds them (and any queued follow-ups) with **Continue**. Repeat crashes and work over a day old always wait ([Turns](agent-turns.md)). |

</details>

<details>
<summary><b>Where each part runs</b></summary>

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

</details>

<details>
<summary><b>The agent pages</b></summary>

| Page | What it holds |
| --- | --- |
| [Engines and drivers](agent-engines.md) | The contract every driver meets, how each engine runs, installing and pinning engines |
| [The conversation and its engine session](agent-conversation.md) | A conversation's files, the journal, the one lane, modes and what Matter answers for the person, switching engines |
| [Turns](agent-turns.md) | A turn's life, Send now, forks and side questions, declines, plans, usage limits |
| [An agent's tools, skills, cards and MCP Apps](agent-tools.md) | What the engine reaches through the endpoint, quarks' skills, cards |
| [Subagents](agent-subagents.md) | Helpers on any engine, each a conversation of its own, and the engine's own subagents |
| [Schedules](agent-schedules.md) | Messages a conversation sends itself |
| [How a conversation is drawn](agent-timeline.md) | `src/ui/conversation/`: the timeline, the message box, Stop |
| [Quarks' agents](quark-agents.md) | Agents a quark runs: naming, engine moves, identity, rest |

</details>

<details>
<summary><b>Main's handle and the agent process</b></summary>

`Agent` (`src/server/agent.ts`) starts one agent process on demand; concurrent callers share it. It forks `src/agent/agent-process.ts` with Electron as Node, in a process group of its own recorded in `processes.json`. Its scope owns the child, recent output and pending requests. Ending the scope fails those requests and ends the processes it recorded. The start message carries the endpoint address, token and person.

Main keeps each `tell` message until the agent process acknowledges writing it, then retries unacknowledged messages after a restart (`kept.ts`). Windows, notices, quarks and the usage-limit scheduler subscribe to Agent’s events; `Agent` calls none of them.

Agent exists before the host. A quark asking for an agent during startup waits for the process to start.

The window reaches it through its computer's connection (`Connection.agent`, from `window.matterAgent` at the page's start, `src/contract/channels.ts`). Each request is one of `agentRequestSchema` (`src/agent/protocol.ts`), answered with an `AgentReply`. `set-access`, `greet`, `discover-options` and `choose` are answered once done (`isAnswered`): A `choose` answer names where the pick went (`PickOutcome`): `applied`, the conversation is on that engine; `queued`, it is saved and the running turn holds the move until its end; `superseded`, a later pick replaced it before it took effect. Otherwise it is why the pick couldn't be saved or the conversation couldn't move, the first move's failure included, which also ends the agent's start. The view that says where it went is sent just before the answer, and `set-access`'s likewise. Picks are taken one at a time, each answered in turn, and the last is where the conversation ends (`engineSelection`, `src/agent/engine-selection.ts`). The window reads a pick through `AgentState.choose`. A conversation's own `switch-engine` answers the same outcome (`AgentControlResult.picked`): the message box's picker holds a pick for the agent's news only while it is `queued`, and lets go of one applied or replaced. A bare success is an older computer's answer, which a page meets when it drives another computer's Matter: it is read as `applied`, as it meant then. Where an engine stands, for the conversation, the first open and Settings → Agent, is one model (`src/renderer/engine-standing.ts`, [Engines and drivers](agent-engines.md)).

When the agent process ends, main ends the processes it recorded, rejects requests on their way (`AGENT_ENDED`), and tells the window. The reason shows only for a start that failed on Matter's own coded failure. For an end with a nonzero code and no coded failure, `_agent.log` keeps the last 4,000 characters of its stderr (`STDERR_KEPT`). Quarks' agents are opened again by one fiber on the clock, after 1 s, doubling with jitter, until three quick ends leave them `AGENT_REOPEN_FAILED` (`REOPEN`, `reopen.ts`). On quit, the service's finalizer sends `quit` and ends the group after 5 s (`QUIT_MS`).

</details>

<details>
<summary><b>Inside the agent process</b></summary>

`agent-process.ts` owns the process's one `ManagedRuntime` and is its one Effect edge: main's `ToAgent` requests run concurrently there, so Cancel never waits for a download. Typed failures become coded replies, and defects stay unexpected failures.

`agent-service.ts` builds every conversation's session the same way (`sessionOn`), and `deliver` (`conversation-delivery.ts`) hands each what main addressed to it. A conversation's background work (news, acknowledgements, rest, continuing) lives in its scope and ends with it. Each installation's semaphore orders opening, moving and deleting its agents.

</details>
