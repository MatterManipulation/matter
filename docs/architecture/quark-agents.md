# Quarks' agents

A [quark](../glossary.md#quark) can run agents of its own, such as one per project. They run beside [Matter's agent](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent) on the same [engines](../glossary.md#engine) and sign-ins.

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

The quark names only a key, and main says which installation is asking. The person's answers come from Matter's page, never the quark's process.

## Rules

- **A quark reaches only its own agents.** Main names the [installation](../glossary.md#installation) from the request's channel, never from the quark, and the key is the quark's (`answerAgentsRequest`, `src/server/quark-agents.ts`).
- **An agent opened with `access: "read"` starts without its folder's engine configuration, whatever its mode later; the folder's version control still runs.** Its recorded access reaches its engine's start, and its forks', helpers' and side questions' (`SessionStart.untrustedFolder`), and it starts no helper on another computer; what each engine leaves out, what that covers, and Antigravity's refusal are in [What is trusted](trust.md).
- **Each agent has its own token on the [endpoint](../glossary.md#endpoint),** so its tool calls and [tasks](../glossary.md#task) are its own. When the quark's process ends, main closes its agents and revokes their tokens before the quark may start again (`release` of the agents port, `src/server/host-ports.ts`). The tokens go even when a program an agent ran can't be verified gone (`releaseQuarkAgents`). A request still waiting then stops there: it carries its process's run, so it gets no token and opens no agent ([decision](../decisions.md#a-request-of-a-quarks-agents-ends-with-its-processs-run)).
- **An item addressed to one life of an agent reaches only that life.** The address is installation, key and record, and an item for a record that differs is refused (`AGENT_GONE`, `deliverTo` in `src/agent/quark-sessions.ts`).
- **A send resolves once the [journal](../glossary.md#journal) has it.** A message from the quark or another agent reaches the engine as theirs (`from`), never as the person's.
- **What the person wrote stays theirs when a quark hands it on.** A quark that held the person's message (a first message, while it made a worktree) sends it with the handle's `send`, as the person's own, once per id. `personMessageSchema` (`src/sdk/agents.ts`) is that message in its JSON form, which a method takes and state keeps; Matter reads it as the message it sends (`agentMessageSchema`) when it is sent.
- **An open reads no journal.** `Agents.open` answers where the agent stands, with the journal sequence it was read at. Its journal crosses to the quark only when the quark first uses the handle's `changes` or `read`.
- **`Agents.statuses` lists opened agents without reading their conversations.** `agentsOf` (`src/quark-host/agents-service.ts`) combines open replies and main’s news by journal sequence. It inserts an entry when open is requested and ignores late news for deleted entries. The model is the session's own model option, never a label read back: the model a choice not yet taken names, as the one it was opened with before its first turn, else the one it runs. An absent entry is at rest; the quark’s process ending closes its agents.
- **How an agent stands is one word, the kit's** (`AgentStatus.standing`, `agentStandingOf` and `AGENT_STANDING_WORDS` in `src/sdk/agent-state.ts`), the first that holds:

  | Standing | Words | When |
  | --- | --- | --- |
  | `failed` | Failed | It can't go on: its engine failed, its journal can't be written, Matter's tools don't reach it. |
  | `approval` | Pending approval | An approval, confirmation or form waits for the person, its own or a helper's. |
  | `input` | Awaiting input | Its own question waits for the person. |
  | `setup` | Needs setup | Its engine waits to be set up, signed in to, given access or a choice. |
  | `working` | Working | Its turn runs and does something. |
  | `connecting` | Connecting | Its engine connects for work it has. |
  | `waiting` | Waiting | It waits on work it started: its turn ended, or only waits in Matter's wait or on its engine's own subagents (`AgentState.blocked`), while a helper, subagent or background work goes on. |
  | `plan` | Plan ready | Its plan waits for Implement (`AgentState.planReady`). |

  The first three wait on the person (`AGENT_STANDS_ON_PERSON`). None means at rest; what the person hasn't looked at is the quark's (Code's Completed). The session computes `blocked` and `planReady` in its view (`src/agent/engine-session/state.ts`); `Helpers.wait` marks only its originating turn, until that turn stops or ends. Codex's structured native wait marks its call; a native child still running after the turn ends also reads Waiting. Only what a person reads goes by it: `running` and `settled` decide as before.
- **Only Matter's page answers the agent's approvals, confirmations and forms, or sets its [mode](../glossary.md#mode)** (`matterAgent.act`), and the SDK has no mode ([What is trusted, and by whom](trust.md)). What the backend can answer is the agent's own question (its engine's question tool), with `answerQuestion` in a handler serving an agent's call: Matter takes who answered from that call, and the person may answer first ([Subagents](agent-subagents.md)).
- **The agent's folder is fixed once recorded** (`AGENT_DESCRIPTOR_CHANGED`). A new agent's missing folder is refused, never replaced (`AGENT_FOLDER_MISSING`).

## Why it is shaped this way

- **Matter keeps one agent, and organising agents is a quark's job.** Projects and conversations are a way to organise agents, so they belong in a quark. Cost: a quark that organises agents carries that code itself. ([decision](../decisions.md#matter-keeps-one-agent-organising-agents-is-a-quarks-job))
- **A quark's agents do what Matter's agent does.** An installed quark is trusted code, so limits protected nothing. Cost: every agent feature ships for them too. ([decision](../decisions.md#a-quarks-agents-do-what-matters-agent-does))
- **A quark knows its own agent by Matter's stamp.** Main stamps a call with the key of the quark's own agent behind it (`Call.ownAgent`), through every quark the call passes. Cost: a handler that trusts its own agents more must also check the call came from an agent directly (`caller.kind`). ([decision](../decisions.md#matter-stamps-a-call-from-a-quarks-own-agent))
- **An agent's state means what T3 Code's thread states mean, with Needs setup Matter's own.** Each surface had derived its own, and Matter's "Waiting" meant the person. ([decision](../decisions.md#an-agents-state-means-what-t3-codes-thread-states-mean-with-one-matter-adds))
- **A quark that lists its agents reads no conversation.** Opening an agent used to bring its whole journal to the quark, so a list of a hundred threads read a hundred conversations to draw a hundred dots. Turned down: a second, cheaper kind of open, and a new request to main for every agent's state. Cost: a handle's `changes` can fail where it starts the read.

## How it fails

| What goes wrong | What the person or quark sees | What Matter does |
| --- | --- | --- |
| The engine isn't installed, or no mode is chosen | `needsSetup`, or `needsAccess` | Connects once the engine is ready or the person chooses |
| The agent process ends | The conversation reads again | Opens each agent again with backoff. Past three quick ends, each stays `AGENT_REOPEN_FAILED` until its quark gets it again. |
| An item reaches a record made again | `AGENT_GONE`, or `AGENT_REPLACED` for a schedule | Refuses it |
| Main doesn't answer the quark in 30 s | `AGENT_REQUEST_TIMEOUT` | The outcome is unknown |
| The journal can't be read when a handle's `changes` or `read` first asks | That `changes` or `read` fails with main's failure | The next use asks again, and the failed read leaves nothing listening |

## Reference

<details>
<summary><b>What a quark is given</b></summary>

`Agents.open` opens an agent under a key, making it when new, and returns a handle (`src/quark-host/agents-service.ts`).

| API | Result |
| --- | --- |
| `tell`, `send` | The quark’s message, or with `from` another agent’s words it passes on (its claim, drawn as that agent’s via the quark); the person’s forwarded message. |
| `answerQuestion` | Answers the agent’s own open question, as the agent behind the handler’s call. Never an approval, a confirmation or a form. |
| `stop`, `retry`, `fork`, `delete` | Agent lifecycle actions. |
| `setOption`, `switchEngine` | What it runs on, as the person's picker: main's `set-option` and `switch-engine` reach `QuarkSessions.setOption` and the window's own move (`windowRequest`). No engine offers its access as an option (each driver's test sets every option it offers and finds its mode unchanged), so these never change it. |
| `changes`, `read` | Live journal; pages of 100 entries. The first use requests the snapshot. |
| `Agents.list`, `.engines`, `.options`, `.statuses` | Recorded agents, available engines, engine options, opened-agent status. |

Open and first journal read are separate requests (`open` / `get`, `agents-broker.ts`). A request to main fails `AGENT_REQUEST_TIMEOUT` after the 30 s `QUARK_LIMITS.callMs` bound. The open answers the agent’s state and journal sequence; the first journal read answers its snapshot, kept current from main’s news in a scope of its own. Main issues the same endpoint token for each opening of an agent.

The live `AgentState.folder`, when present, is its working folder (`publicState`, `src/agent/public-agent.ts`). The shared approval panel uses it for relative file targets and keeps full paths in Details.

The agent process runs one `EngineSession` per agent (`src/agent/quark-sessions.ts`). A quark agent's forks are in [Resource lifecycle](lifecycle.md).

</details>

<details>
<summary><b>When its engine runs</b></summary>

Its engine starts when it has work: a message, an engine switch, a compaction or an app's request. It rests after ten minutes settled (`REST_MS`, `src/agent/agent-config.ts`), keeping its session. It stays awake while background work, a live task it started, or a helper runs. [Helpers](agent-subagents.md) have their own conversations and close with their agent.

The quark's instructions go before a session's first prompt that isn't a command, and again before the next whenever they change.

</details>

<details>
<summary><b>Its files and its record</b></summary>

Each agent's record (`agent.json`, `src/home/quark-agents.ts`) and its conversation's files are under `<home>/agent/quarks/<installation>/<key>/`. Removing a quark deletes them with its other stores and schedules, so a reinstall starts with none.

</details>

<details>
<summary><b>Moving to another engine</b></summary>

The descriptor's engine is where a new agent starts; one naming none starts on the engine the person chose for Matter's own agent (`AGENT_NO_ENGINE` while there is none), which the agent process reads only then: an agent recorded is opened on its own engine, whatever Matter's agent is on. The person's engine choice in its conversation moves it as Matter's agent moves ([The conversation and its engine session](agent-conversation.md)), between turns and in the installation's lane. A `switch` record marks where the new engine took it up, and that engine reads what it missed from the journal. Closing an agent interrupts a move on its way.

</details>

<details>
<summary><b>The address, hop by hop</b></summary>

A `ConversationAddress` (`src/sdk/conversations.ts`) is Matter's agent's, a side question's, or one life of a quark's agent by installation, key and record.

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

- What main addresses to a conversation goes to the agent process by one route (`conversation` in `protocol.ts`, `Agent.toConversation`): a call's [card](../glossary.md#card), a page, a schedule's run, an app's request, a quark's note to Matter's agent (`Agents.tell("matter", text)`, refused at once with `AGENT_NO_ENGINE` when no agent is chosen in Matter yet, keeping nothing for later), and the person's acts (their message, Stop, Try again, a control, an engine switch, Restart). Matter's reports to a quark's agent go by their own route (`quark-agent-report`), kept by main until written.
- Only items carrying a record's address are held to it. A quark's handle asks by key, so it reaches whichever life the key has now.
- A call's conversation is the one its caller carries from the call's arrival (`Caller`, `src/quark-host/callers.ts`), which a card it publishes goes to (`shownOf`).
- A quark's window reads its agent by key alone (`matterAgent.conversation.snapshot`) and names the record that read was of in all it asks.
- News of another life under the key reads the agent again, so the window never keeps one life's news in another's journal.

</details>

<details>
<summary><b>Kept open by Matter</b></summary>

Main records each quark agent as its quark last got it (`src/server/agent.ts`). When the agent process ends, main starts the next and opens each agent again on its own session. The pace is `REOPEN` (`src/server/agent/reopen.ts`): a second first, doubling with jitter for each end within a minute of the last, and failed past three tries. Each reopen counts as one of its quark's requests, so the quark's stop waits for it, and one its quark closed or deleted meanwhile isn't kept.

A finished task wakes its agent as Matter's message, kept until written. What the agent asks waits in Matter's card beside everything else, named by quark, agent and `place`.

</details>
