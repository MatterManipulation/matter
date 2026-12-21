# Turns

A [turn](../glossary.md#turn) runs from a message (or engine wake) until the agent answers, you stop it, or it fails.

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

Stopping before the engine starts writes no turn record (user words return to the box; others drop). Dropping before confirmation without Stop leaves the message `unknown`, never auto-resent.

## Rules

- **One turn at a time, settled once.** A turn slot is claimed before writing its message; it begins on `turn-started` (`start` record) and settles once. Late output from a stopping or ended turn is dropped, except running subagent work.
- **Steering and Send now.** Mid-turn messages steer at the next step if accepted (user steers wake subagent waits immediately, [Subagents](agent-subagents.md)); otherwise, and for commands or schedules, they queue in send order. Since no engine cancels one tool alone, **Send now** interrupts the whole turn, re-queues held steers at the front (replaying any that raced Stop), and marks the turn `sentNow` so helper parents don't report a stop.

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

- **Stop never loses user words.** Unread user messages enter `returning` and return whole via `takeBack` (another window claims them only if the sender is gone). If an engine ignores Stop for 5 s (`STOP_SETTLE_MS`), the turn cancels, kills, and restarts it.
- **Native forks and read-only side questions.** Forks copy the journal up to a finished turn and call `EngineDriver.fork` at its checkpoint to reuse prompt cache (1 h estimate; past it, "New chat from a summary" leads). Side questions fork read-only into `<home>/agent/sides/<id>/` with no endpoint, helpers, schedules, or engine switching, and auto-decline plans.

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

- **Plans, declines, and OpenCode fast-fail.** Plans (`proposal`) run via `DriverSession.implement` or a queued message, then restore `beforePlan` (read-only quark agents still confirm). Decline notes persist to `answer` before reaching the engine (Codex gets them as a follow-up message). OpenCode fails on its first retry notice for fatal transport codes (`ECONNREFUSED`, `ENOTFOUND`, `EAI_NONAME`, `ERR_NAME_NOT_RESOLVED`).
- **Usage limits hold the queue and recover.** On a structured rate-limit end, the queue is held in memory until recovery picks the fallback model, schedules a fixed `reset` continuation (if reset is reported), or waits. Holds release on Send now, any new turn, restart, or 2 min past reset (`MISSED_MS`). Side questions skip both paths.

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

- **Interrupted work honors Continue interrupted work.** Clean cut-offs vs crashes (`cutOffKind`) follow `resume` (`always` / `clean` / `ask`). Auto-continue scans unopened quark agents on ready (last 32 KiB/journal), resumes local helpers before their parent, and folds a cut-off note into queued follow-ups. Back-to-back crashes and work >24 h old (`CUT_OFF_MAX_AGE`) always wait.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| Stop unanswered for 5 s (`STOP_SETTLE_MS`) | Ends `cancelled` (or drops if unstarted), kills and restarts engine. |
| Stop races an accepted steer | Marks `maybeUnread` with **Edit**; never auto-resends. |
| Message refused or summary-fork compaction fails | Marks `rejected`; failed summary compaction holds queue until reconnect compacts. |
| User turn finishes with no reply, step, compaction, or card | Writes `completed`; UI shows "ended its turn without a reply" (`silentTurns`), settled (`settledOf`) not answered (`answeredOf`). |
| Usage limit without fallback | With reset: holds queue (**Send now**) until scheduled continuation; without reset: releases queue and waits. |
| OpenCode refused/unresolvable host | Fails on first retry notice, naming model and picker. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Turn state, settlement, steering, give-back, records | `src/agent/turns.ts`, `src/agent/turns/{state,steering,records}.ts` |
| Forks, side questions, approval/question waits | `src/agent/{forks,own-conversations}.ts`, `src/agent/engine-session/asks.ts`, `src/sdk/agent-questions.ts` |
| Usage limits, quota, cut-off resume, silent turns | `src/agent/{limits,quota}.ts`, `src/sdk/{cut-off,turn-answer}.ts` |
