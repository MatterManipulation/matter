# Schedules

A [conversation](../glossary.md#conversation) can send itself a message once, on chosen weekdays at a time, every interval of hours, or at a usage-limit reset. A **check** is a schedule whose script Matter runs in the agent's place, with no turn, waking the agent only for news. The person manages schedules per conversation or in Settings → Schedules; agents propose changes through a confirmation card.

```mermaid
stateDiagram-v2
    [*] --> Due
    Due --> Waiting: its quark is settling
    Waiting --> Due: the quark settled
    Due --> [*]: changed, or agent gone
    Due --> Skipped: missed, late, or quark off
    Due --> Handled: recorded first
    Handled --> Sent: as the person's message
    Handled --> Skipped: didn't reach it
    Handled --> [*]: outcome not saved
    Sent --> [*]
    Skipped --> [*]
```

`last` updates only after the outcome is saved; a crash or failed save keeps the previous value.

## Rules

- **Record handled before dispatch—never send twice.** `Scheduler.run` checks the slot is still due and writes it handled in `<home>/schedules.json` in one serialized step before sending, so crashes or quits never fire duplicates.
- **No catch-up runs, but a one-time message.** Slots >2 minutes late (`MISSED_MS`) or due before Matter started are skipped—except a `once`, which goes late as no later run says it, and a run already waiting on a settling quark, which fires once the quark settles however late. The agent reads the time each run was for, and that it is late.
- **Local-clock rules, no stored timezone.** Schedules store their rule (`once`, `days`, `hours`, `minutes` for a check, or fixed `reset`) and an `after` cursor rather than a next-due timestamp (DST spring-forward runs immediately after; fall-back runs once). One fiber wakes at least every minute (`LOOK_MS`) to catch sleep wakes and clock shifts.
- **Bound to one exact conversation record.** A [quark's agent](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent) schedule binds to that agent life (`AGENT_REPLACED` if recreated; deleted with the agent). Side questions have no schedules.
- **Agent edits wait on a card; Run now does not.** Agents access only their own conversation (`matter_schedules`, `matter_schedule_set`, `matter_schedule_remove`, `matter_schedule_run`; outside agents fail `SCHEDULE_NO_CONVERSATION`). Adds, edits (but for a check its agent mended, below), and removals wait on a trusted [card](../glossary.md#card) and fail `SCHEDULE_CHANGED` on drift. Run now (`matter_schedule_run`) needs no card (message already approved), uses a fresh UUID without moving `after`, and runs while paused.
- **A check is an agent's script, run by Matter.** The agent gives `matter_schedule_set` a `script` (an async function's body over `call(tool, input)` and `last`) and the tools it `uses`; it answers `{ wake?, remember? }`. `wake` reaches the agent as Matter's own report, never as the person's message, and `remember` is the next run's `last`, saved with the outcome after the wake went: a crash between them tells the news again rather than never. Checks repeat, also every 5–59 minutes, which messages may not (`SCHEDULE_TOO_OFTEN`), and never once (`SCHEDULE_CHECK_ONCE`).
- **Connectors of its own engine's account alone.** What the person connected to one provider isn't another's to see, so a script reads the connectors of the account its agent runs on, Claude's or Codex's, and no other's (`CONNECTOR_ELSEWHERE`). The agent process says which engine that is as it makes each call, and again before it answers (`runsOn` in `agent-service.ts`: the open session's, a helper's its own, so a pick waiting for a turn's end counts once it is applied): a conversation moved to another engine stops its checks of the first one's connectors. It calls them as `call("claude/Gmail/search_threads", {…})`, found with `call("tools", { find })`. Matter holds no sign-in and connects to no service: it asks the engine to make the call, in a session no one prompts, with no turn (Claude's `mcp_call`, Codex's `mcpServer/tool/call`), kept open 20 seconds after the last. Only tools a connector marks read-only are listed, and only a listed one is called. An engine's other MCP servers aren't reached: one can mark a tool that runs any code read-only (Codex's `node_repl`). OpenCode, Pi and Antigravity give Matter no way to call theirs without a turn (`agy acp` 1.6.4 has none, for its Gmail and Drive plugins either), so their scripts read quarks alone and their agents use their own connectors in a turn. Only agents in Matter reach connectors, never an outside one. The card and row name each with its engine ("Gmail in Codex"), as two accounts may each have one.
- **A script only reads, on any engine.** Scripts run in QuickJS (`runScript`), a WebAssembly engine made for each run on the server's thread, with no files, network, timers or modules, and `SCRIPT_LIMITS` on computing, memory, time and calls. Values cross as JSON text. Every call goes through the one [gate](agent-tools.md) as the script's agent: a tool not marked `read: true` is refused, and an allowed action that is off, or a handler that asks the person, ends the call without a card. `matter_script` runs the same script once, in chat.
- **A check stops rather than guesses.** It runs twice before the card, the second time on what the first remembered, so one that fails never reaches the person. Before each run its tools' inputs (Claude doesn't say its connectors'), read marks and, for the few tools that declare one (those with a card), outputs are compared with those kept when it was set or last switched on (wording isn't). A quark's package doesn't say what its other tools answer, so scripts throw on an answer they don't expect. A tool that changed, or any failure in a run, one the script caught included, turns the check off, says why in `last`, and tells its agent once, in the answer where the agent asked for the run; the person presses Restart, or the agent fixes it. The agent's fix is tried the same way and restarts it with no card (`restarted` in the answer) while the name, the repeat and what it reads (quarks and connectors) are the ones approved, and the agent tells the person. Anything else, a check the person had paused, or one with no good look since it was last started (`proven`), waits on a card, so a failing check can't wake its agent over and over. Run now leaves a stopped check stopped.
- **One place for schedules.** Claude Code's own timers (`CronCreate`, `CronList`, `CronDelete`, `ScheduleWakeup`) and OpenCode's (`automations`) are off in Matter's sessions: they end with its process, no one sees them, and each look spends a turn.
- **The person never sees a script.** The card, the rows and the agent's steps say what is checked, how often and for whom; only `matter_schedules({ id })` answers a script, to its own conversation's agent.
- **Fixed reset schedules, standalone turns.** Continue-at-reset (`reset`) schedules are immutable (`SCHEDULE_FIXED`, delete only, one per turn), read reset time/engine solely from the failed turn record, and skip if the conversation moved on (`CONVERSATION_MOVED_ON`, [Turns](agent-turns.md)). Scheduled runs always start a turn of their own headed **Scheduled**.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| Matter closed or computer asleep >2 min past due | Sends a one-time message late. Skips any other run and records why in `last`; a check's says nothing, as its next look finds the same. |
| Quark off, stopped, or unreachable | Skips (waits while the quark is starting/stopping with host running). |
| Agent process dies or Matter quits mid-send | Never resends; records skipped or may not have gone. |
| `schedules.json` unwritable | Sends nothing (refuses Run now `SCHEDULES_UNSAVED`), retrying every minute (`LOOK_MS`). |
| Check's tool changed (`CHECK_TOOLS_CHANGED`) or its run failed, a short outage of its service included | Stops the check and tells its agent once. |
| Matter quits during a check | Remembers nothing; the next run finds the same news. |
| Past one-off, drifted card, or replaced agent | Fails `SCHEDULE_PAST`, `SCHEDULE_CHANGED`, or `AGENT_REPLACED`. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Scheduler fiber, time calculation, agent tools | `src/server/{scheduler,agent-schedules}.ts`, `src/home/schedule-times.ts`, `src/quark-host/matter-tools/asks.ts` |
| Scripts: the engine, the tools they reach, `matter_script` | `src/quark-host/{script-sandbox,scripts,scripts-layer,connectors}.ts`, `src/agent/drivers/connector-calls.ts`, `src/quark-host/matter-tools/scripts.ts` |
| Persistence, schemas, UI | `src/home/schedules.ts`, `src/sdk/{schedules,schedules-schema}.ts`, `src/renderer/settings/SchedulesSettings.tsx`, `src/ui/conversation/SchedulesPanel.tsx`, `src/ui/{ScheduleRow,ScheduleEditor}.tsx` |
