# Turns

A [turn](../glossary.md#turn) runs until the agent answers, you stop it or it fails. It usually starts with a message.

```mermaid
stateDiagram-v2
    [*] --> taken: a message starts one
    [*] --> running: the engine began one
    taken --> running: turn-started
    taken --> [*]: refused, or the connection ended
    taken --> stopping: Stop
    running --> completed: the answer
    running --> stopping: Stop
    stopping --> cancelled: ended, or 5 s passed
    stopping --> [*]: it never started
    running --> failed: the engine failed or ended
    running --> interrupted: cut off
    completed --> [*]
    cancelled --> [*]
    failed --> [*]
    interrupted --> [*]
```

A turn is cut off when Matter quits, its quark stops, or the engine begins another turn. A turn stopped before the engine started it writes no turn record: the person's message comes back to the box and another sender's is dropped, even when Stop ends an unresponsive engine after 5 s. If the connection ends without a Stop before the engine said whether it took the message, the message reads as unknown instead.

## Rules

- **A refused or unresolvable OpenCode provider connection ends the turn at its first retry notice.** The row names the model and opens its picker. Timeouts, temporary DNS failures and overloaded models keep the engine's retries. OpenCode exposes the transport family but only its message carries the native network code; the driver explicitly recognises `ECONNREFUSED`, `ENOTFOUND`, `EAI_NONAME` and `ERR_NAME_NOT_RESOLVED`. Other engines do not distinguish a refused address from a slow connection in a structured signal, so their retries stay with them.
- **One turn at a time.** A turn is taken before its message is written, so two sends can't both start one (`makeTurns`, `src/agent/turns.ts`).
- **A turn starts when the engine says so,** written as a `start` record, and settles once.
- **Work belongs to the turn its event names.** What an ended or stopping turn says is dropped, but a running subagent's work is kept.
- **A message sent during a turn joins it (a steer) if the engine takes it,** at its next step, never cutting into a tool call; the person's ends the turn's wait for its subagents, so that step comes at once ([Subagents](agent-subagents.md)). Otherwise, and for a command or a scheduled run, it waits for a turn of its own; a steer the engine didn't take waits in the place it took as it was sent, so two that come back in another order wait in the order they were sent.
- **Stop never loses the person's words.** What the engine hadn't read of theirs comes back to the box (`returning`): the box they were typed into, though every window showing the conversation hears it, the one on the agent's own computer first. Another box takes them only after a few seconds, when the box they came from is gone (`outbox.ts`).
- **A message that started no turn ends none.** Matter never sends again by itself what ran, or may have.

## Why it is shaped this way

- **Steering only.** Turned down: a visible queue with controls. Cost: a message that can't join waits, faded. ([decision](../decisions.md#steering-only-no-queue-to-manage))
- **Send now interrupts the whole turn, and says so.** None of the engines stops one tool by itself. Turned down: Stop then send, since Stop gives words back. Cost: the turn's other work stops too. ([decision](../decisions.md#send-now-interrupts-the-whole-turn-and-says-so))
- **A fork is the engine's own fork,** so it reads the parent from the engine's cache: a measured Claude fork read 32,067 of 32,250 tokens there. Cost: offered only after a finished turn, on engines that can cut. ([decision](../decisions.md#a-fork-is-the-engines-own-fork))
- **A usage limit goes on by itself.** A limit should cost a wait, not a press. Cost: with no fallback and no reset time, nothing goes on, since Matter never guesses one. ([decision](../decisions.md#a-usage-limit-goes-on-by-itself))
- **A usage limit holds what waits.** A message sent to the limited engine fails, and the recovery after it never ran. Cost: what the person sends meanwhile waits too, until the reset or their Send now. ([decision](../decisions.md#a-usage-limit-holds-what-waits-until-its-recovery-decides))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| Stop gets no answer in 5 s (`STOP_SETTLE_MS`) | "Stopping…", then the turn ends cancelled. One the engine hadn't started ends with no record | Ends the engine and starts it again on the same conversation. |
| Stop came just after the engine took a steer | "You pressed Stop, maybe before the agent read this", with Edit | Never sends it again (`maybeUnread`). |
| A message never reached a turn | "Not delivered", with why | Writes it `rejected`. |
| New chat from a summary couldn't compact | Its connection shows failed | Holds its queue until a reconnect compacts it. |
| A turn the person's message started (not one they steered into a turn the engine began) completes with no reply: no words, no step, no compaction it finished, no card answered, and the message no command | "Claude ended its turn without a reply", one quiet line on the turn's end | Writes the turn completed as any other, with nothing more: the line is read from the turn's own records where the transcript draws its ends (`silentTurns`, `src/sdk/turn-answer.ts`), so a journal from before reads the same way. It hasn't answered (`answeredOf`, `public-agent.ts`), though it has ended (`settledOf`), so nothing waits on it and the person is told it finished. |
| A usage limit, with no fallback and no reset time | "Limit reached · no reset time given", and "Choose another agent or model below, or try again later." | Waits for the person. What waits in the queue goes to the engine as it is. |
| A usage limit with a reset, no fallback, and messages waiting | "Limit reached · resets …", "Continues then" with Cancel; the first message waiting says "Waits for the limit", with **Send now** | Holds them until the continuation goes, then sends them in order. Send now sends them at once to the limited engine; Stop gives them back to the box; another engine takes them. |

## Reference

<details>
<summary><b>A turn's records and the queue</b></summary>

- **Order.** `Turns` writes only in the conversation's lane and never waits on it. Stop marks the turn stopping before the lane. What it learns later (a steer's outcome, a refused prompt) comes back through its owner's `enqueue`.
- **The queue waits** while a turn runs, Matter's message is on its way, or a steer waits to hear what became of it. It goes again whenever the last steer settles.
- **`start`** is what recovery, the turn's time, `answeredOf` and `settledOf` read, and a `turn` record follows only a `start`. Opening ends as `interrupted` any turn whose `start` has no end.
- **A turn's end** keeps its `engine`, its tokens, and for a finished one its engine's checkpoint (Claude's last message, Codex's turn) with the context it held.
- **Stop** marks the turn stopping at once, drops its late output and asks the engine to cancel (`Turns.stop`). In the lane it closes the turn's open calls as cancelled, leaving a running subagent's. The turn settles when the engine ends it, or after 5 s, when the turn itself ends the engine and starts it again (`port.kill`, then `port.restart`). That one rule covers a Stop nobody watches, so there is no Force stop. A message still waiting for its helper's worktree settles at once, its engine untouched ([Subagents](agent-subagents.md)).
- **Giving back.** A box of the conversation takes a `returning` message back whole (words, shared items, attachments) through `matterAgent.takeBack`, which main grants the first to ask. The message then ends `dropped`. Edit on a refused or maybe-unread message uses `matterAgent.copyBack`, which changes nothing. Another's message caught on its way as Stop ended its own turn ends `dropped`.

</details>

<details>
<summary><b>Send now</b></summary>

```mermaid
sequenceDiagram
    participant P as The person
    participant S as The conversation
    participant E as The engine
    P->>S: a message, while a tool runs
    S->>E: steer it
    E-->>S: held for its next step
    P->>S: Send now
    S->>E: interrupt the turn
    E-->>S: the turn ended, and each message's fate
    S->>E: the next turn, with them first
```

- **Which messages wait for it:** the person's, steered into the turn, that the engine holds for its next step (Claude's, OpenCode's and Pi's, which say so, `held`) and that nothing of the agent's followed. They are `AgentState.sendNow`, at most 64 (`SEND_NOW_MAX`), shown dimmed with a clock while Stop reads Send now. A steer the engine takes at once, as Codex's `turn/steer` does, never waits.
- **Pressed** (`Turns.sendNow`), it stops the turn as Stop does. Once the turn has ended and the engine said what became of each message, those it named go to the front of the queue in the order sent, as the same records, to start the next turn.
- **The race.** One the engine took between the press and the stop goes again: the agent may see it twice rather than never. One it took before the press stays where it went. Nothing of Matter's goes with it.
- The turn Send now ended is recorded `sentNow` (`transcript-schema.ts`): never shown, read by whoever hears of a turn's end, so a helper's parent is not told of a stop when the person only pushed a message in ([subagents](agent-subagents.md)).

</details>

<details>
<summary><b>Forks and side questions</b></summary>

```mermaid
flowchart LR
    subgraph P["The parent, only read"]
        PJ[("Its journal")]
        PS["Its engine session"]
    end
    subgraph F["New chat from here"]
        FJ[("Journal up to the turn")]
        FS["Session forked there"]
    end
    subgraph Q["A side question"]
        QS["Read-only fork, kept by the engine"]
    end
    PJ -->|"copied"| FJ
    PS -->|"forked at the checkpoint"| FS
    PS -->|"forked at the last turn"| QS
```

| | New chat from here | New chat from a summary | A side question |
| --- | --- | --- | --- |
| Offered on | a quark's agent whose quark declares a `fork` hook | the same, first when the cache is cold | any conversation but a side question, once a turn has finished |
| Reads | the journal up to that turn, and the engine's session forked there | the same, compacted before its first message (`compactFirst`) | the parent's last finished turn |
| Can do | what its quark's agent can | the same | read files and the web: no Matter tools, no helpers, no changes |
| Lives | another agent of its quark, under the key its hook gives | the same | `<home>/agent/sides/<id>/`, until it closes |

- **The cache.** A fork typically reads from the engine's cache for an hour after the parent's last turn. Matter can't see the cache, so the hour is its estimate (`ENGINE_CACHE_MS`, `src/sdk/agents.ts`, `AgentState.forkCachedUntil`). Past it, the window says New chat from here uses more of the person's limit (`fork.rereads`) and offers New chat from a summary first.
- **The fork's files** (`forks.ts`): the parent's journal up to the turn, a `fork` record at its top, the pictures its records name, and nothing that was on its way. Its session file's origin is `fork` (`SessionOrigin`). It forks the engine's session as it first opens (`EngineDriver.fork`) and saves it as a session to resume with its first prompt.
- **A quark's fork** is keyed by its declared `fork` hook. The build marks its manifest `forks`, which the window reads.
- **A side question** runs in its engine's read-only mode, with no endpoint and no subagent tool of Matter's. Claude's own `Agent` tool stays. OpenCode keeps every fork it makes, so it refuses one. A server of the person's under Matter's name is refused too. It hears so first (`SIDE_TOLD`). Its conversation refuses Permissions and Implement (`SIDE_READ_ONLY`), schedules, allowed actions and another engine (`SIDE_ENGINE_FIXED`). A plan it proposes is declined at once (`SessionStart.declinePlans`).
- **Where a side question works:** its parent's folder, as main kept it when it was asked (`Agent.sideFolder`). Matter writes its conversation and a copy of the journal under `<home>/agent/sides/<id>/` (`forks.ts`). The engine keeps nothing of it (Claude's `persistSession: false`, Codex's ephemeral thread), but Pi writes a session file that a crash leaves behind. `own-conversations.ts` holds it with its own address and news. Any Matter's files a crash left go as the agent process starts.

</details>

<details>
<summary><b>Declining with a reason</b></summary>

The person's note on a decline travels with their act and is written on the `answer` record before the engine hears it. Claude, OpenCode and Pi take it in their own denial (`EngineDriver.declineNotes`). Codex's reply carries a decision only, so it hears the note as Matter's message starting the next turn: its decline may end the turn that asked, which would never read a steer.

A call the person declined ends `declined` where the driver can tell. Pi's reports it `failed`.

</details>

<details>
<summary><b>Plans and compacting</b></summary>

- **A plan.** In plan mode, Claude's and Codex's plan is a `proposal` record, drawn as a card. OpenCode holds no plans and Pi has no plan mode. A newer plan marks an open one `refined`.
- **Implement** calls `DriverSession.implement` with the engine's ID for that plan, kept only for the live session (`Turns.planOf`). An engine that still holds that plan carries its turn on. Otherwise Implement queues a message as the person's, "Implement this plan.", with the plan attached.
- **After Implement** the conversation returns to the mode it had before plan mode (`beforePlan` in its session file, carried to another engine with the mode), never more. A quark's read-only agent leaves read-only only once the person confirms how agents work, named on its card, refused if that changed since.
- **Compact** wakes an engine at rest and answers once the compaction ends, which a `compaction` record shows. Its size after is counted as the context's reading counts it: Claude's own count leaves out the system prompt and tools, so its driver reads the context again.

</details>

<details>
<summary><b>Usage limits</b></summary>

```mermaid
flowchart TB
    L["A turn ends on a usage limit"]
    W["Its end is written"]
    F{"A fallback model?"}
    T["The fallback takes over"]
    R{"A reset, on this turn and engine?"}
    C["Continue at reset, scheduled"]
    N["Waits for the person"]
    L --> W --> F
    F -->|yes| T
    F -->|"no, or it fails"| R
    R -->|yes| C
    R -->|no| N
```

- **The reading.** A limited turn keeps its `cause` and `resetsAt`, the reset of the limit that refused that turn, as its engine gives it with the turn's end (`TurnEnd.resetsAt`). Claude names each limit that refuses in its `rate_limit_event` (`rateLimitType`, with its reset), or in the reading its API error carries (`api_error_params.rate_limit_info`, rejected: `claudeRefusal`), which counts for that turn alone, named or not; a result with no API error before it says what it was by its HTTP status (429 a rate limit, 529 overloaded); Codex's is the plan's own used-up windows (`codexPlanReset`, `src/agent/quota.ts`), which a model's limit never moves; its retries spent on HTTP 429 (`responseTooManyFailedAttempts.httpStatusCode`) are that usage limit only while the plan's limit reads reached (`codexPlanReached`), and too many requests for now otherwise. A limit made of several resets at the latest of theirs, and one that names no reset gives none. OpenCode and Pi give none.
- **What waits is held** from the limited turn's end, in its lane task, until its recovery decides (`holdForLimit`, `limitHolding`, `src/agent/engine-session/state.ts`): nothing in the queue starts a turn on its own (`idle`, `messages.ts`). The fallback's word and the continuation go ahead of it (`front`) and let it go; with no fallback, and no reset or one already passed as it decides, `afterLimit` lets it go at once (`letGo`). The person's Send now sends it as it is (`sendNow`); while held, `AgentState.sendNow` lists what it holds, whoever wrote it, a helper's report included, and the first of it says "Waits for the limit" with **Send now**. A turn after the limited one ends the hold, and a hold never outlives its reset: two minutes past it (`MISSED_MS`, `src/home/schedules.ts`, the scheduler's own window for a run's going late), when no continuation can still go, what waits goes in its order with no word to go on, whatever became of the continuation (cancelled, deleted, its run missed as the computer slept). The session reads that from the turn's reset and the clock wherever it drains, and sleeps until then in its own scope, as nothing else may wake it. It lives in memory: a restart lets what waits go.
- **Fallback applies to the limited turn only** (`afterLimit`, `src/agent/limits.ts`). It reads the person’s Settings → Agent → Fallback model preference (`fallback` in `<home>/agent-preferences.json`) when the limit occurs. It saves that model, switches engines if needed and sends a continuation only if the limited turn is still last and no turn runs, ahead of what waits. A later turn or engine switch cancels this path. If fallback switches engines and then fails, the conversation stays there; the old engine’s reset no longer applies.
- **Continue at reset** is one schedule per turn whose rule is a `reset` (`ResetRule`: that instant, the turn and its engine), set by main when the agent process sends `limited`. It sends "continue", which no edit changes (`SCHEDULE_FIXED`), ahead of what waits. The person can cancel it, and `matterAgent.schedules.continueAt` sets it again. The conversation skips it (`CONVERSATION_MOVED_ON`) once a turn ran after that one or it moved to another engine (`stillAt`, `messages.ts`).
- **Its line in the transcript** ("Limit reached", `UsageLimit`) stays while no turn after it went through, saying what the person can do, and goes once one did, on whichever engine or model (`marked`, `src/ui/conversation/flow.ts`). Choosing another model alone keeps it: that model may be limited too.
- A quit between the fallback's move and its message leaves the conversation idle on the fallback. Side questions take neither path.

</details>

<details>
<summary><b>A turn cut off by a quit, update, restart, or crash</b></summary>

A turn cut off by Matter quitting, updating, or crashing, or by its quark restarting, updating, or crashing, is written `interrupted` with `cutOff: true` and `cutOffKind: "clean" | "crash"`, whoever's agent ran it:

- Matter quit (`Agent.quitting`, the first finalizer of `startLayer`, `src/server/server-graph.ts`): `"Matter quit"`, `cutOffKind: "clean"`.
- Matter update (`Agent.updating`, set before `desk.install`/`desk.restart` in `settings-handlers.ts` and `remote-update.ts`): `"Matter updated"`, `cutOffKind: "clean"`.
- Matter crash (an open turn the transcript repairs as it opens): no `reason` (`turnLine` renders `"Matter stopped unexpectedly while this was running"`), `cutOffKind: "crash"`.
- Quark restart or update (`AgentsReleaseReason` with `follows: "again" | "quarks"` in `slot-lifecycle.ts`): `"<Quark> restarted"`, `cutOffKind: "clean"`.
- Quark crash (`AgentsReleaseReason` with `kind: "crash"`): `"<Quark> crashed"`, `cutOffKind: "crash"`.
- A quark disabled, removed, or broken, or switching engines, cuts nothing off (`cutOff` omitted).

**Continue interrupted work** in Settings → Agent → Advanced (`resume` in `agent-preferences.json`, default `"always"`; legacy `true`/`false` values map to `"always"`/`"ask"`) controls what happens when Matter or the quark starts again (`src/sdk/cut-off.ts`):

- **Always (`"always"`):** continues automatically after quits, updates, restarts, and crashes. Only back-to-back crashes trip the loop guard (`"again"`), so back-to-back updates or restarts never lock the agent out.
- **Only after updates & restarts (`"clean"`):** continues automatically after clean quits, updates, and restarts, and holds crashes for the person with a **Continue** button.
- **Ask before continuing (`"ask"`):** never resumes on its own; every cut-off turn shows its reason with a **Continue** button and a **Settings** link.
- Anything cut off over 24 hours ago (`CUT_OFF_MAX_AGE`) always waits for the person (`"old"`).
- **Auto-reopen for quarks:** when any quark becomes `ready`, main sends `quark-agents-cut-off` and the agent service scans unopened recorded agents of that installation (`QuarkSessions.cutOffKeys`, fast-skipping settled journals via a 32 KiB tail check before reading with `readEntries`) and reopens any with a resumable cut-off turn or running helper so settled threads don't stall until clicked. Under `"ask"`, nothing is scanned or reopened.
- **Queued follow-ups:** when messages were already queued behind a cut-off turn, `initCutOffHold` holds the queue synchronously on load so nothing drains before the preference is checked. Under `"ask"` (or when held), the queued message shows `"Waiting until you continue"` until **Continue** is pressed (or the person sends a new message). When it runs (automatically or on **Continue**), Matter marks `continue:<turn>` as `carried` and prepends a brief cut-off note (`CONTINUE_QUEUED_NOTE`) to the queued prompt so the agent sees the interruption in one turn without wasting an extra turn.
- **Subagent ordering:** when a parent and its local helpers were both cut off, `helpers.resume` resumes the helpers first and passes their names into the parent's carry-on prompt so the parent waits for them instead of duplicating work. Pressing **Continue** on a held parent also resumes its held helpers (`helpers.continueHeld`).
- **Chat UI:** a cut-off line carrying on shows `"… while this was running. Carrying on; press Stop to end it. · Settings"` while the carry-on turn runs, then `"… while this was running · Settings"`; a held cut-off turn shows `HeldCutOff` with its reason, **Continue**, and **Settings**.
- Side questions carry nothing on.

</details>

<details>
<summary><b>Where the code is</b></summary>

- Turn settlement lives in `src/agent/turns.ts`, with steering and give-back in `turns/steering.ts`, and streamed text, calls, subagents and pages in `turns/records.ts`.
- Each engine connection's driver requests live in a child scope of its session, so closing either interrupts them.
- Approvals and questions wait in `src/agent/engine-session/asks.ts`. A card's removal is installed before it is shown, so an interrupted request never leaves one behind.
- Question parsing and answer checks share `src/sdk/agent-questions.ts`.

</details>
