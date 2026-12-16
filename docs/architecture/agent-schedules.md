# Schedules

A [conversation](../glossary.md#conversation) can send itself a message once, on chosen weekdays at a time, every interval of hours, or at a usage-limit reset. The person manages schedules per conversation or in Settings → Schedules; agents propose changes through a confirmation card.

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
- **No catch-up runs.** Slots >2 minutes late (`MISSED_MS`) or due before Matter started are skipped—except a run already waiting on a settling quark, which fires once the quark settles however late.
- **Local-clock rules, no stored timezone.** Schedules store their rule (`once`, `days`, `hours`, or fixed `reset`) and an `after` cursor rather than a next-due timestamp (DST spring-forward runs immediately after; fall-back runs once). One fiber wakes at least every minute (`LOOK_MS`) to catch sleep wakes and clock shifts.
- **Bound to one exact conversation record.** A [quark's agent](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent) schedule binds to that agent life (`AGENT_REPLACED` if recreated; deleted with the agent). Side questions have no schedules.
- **Agent edits wait on a card; Run now does not.** Agents access only their own conversation (`matter_schedules`, `matter_schedule_set`, `matter_schedule_remove`, `matter_schedule_run`; outside agents fail `SCHEDULE_NO_CONVERSATION`). Adds, edits, and removals wait on a trusted [card](../glossary.md#card) and fail `SCHEDULE_CHANGED` on drift. Run now (`matter_schedule_run`) needs no card (message already approved), uses a fresh UUID without moving `after`, and runs while paused.
- **Fixed reset schedules, standalone turns.** Continue-at-reset (`reset`) schedules are immutable (`SCHEDULE_FIXED`, delete only, one per turn), read reset time/engine solely from the failed turn record, and skip if the conversation moved on (`CONVERSATION_MOVED_ON`, [Turns](agent-turns.md)). Scheduled runs always start a turn of their own headed **Scheduled**.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| Matter closed or computer asleep >2 min past due | Skips the run and records why in `last`. |
| Quark off, stopped, or unreachable | Skips (waits while the quark is starting/stopping with host running). |
| Agent process dies or Matter quits mid-send | Never resends; records skipped or may not have gone. |
| `schedules.json` unwritable | Sends nothing (refuses Run now `SCHEDULES_UNSAVED`), retrying every minute (`LOOK_MS`). |
| Past one-off, drifted card, or replaced agent | Fails `SCHEDULE_PAST`, `SCHEDULE_CHANGED`, or `AGENT_REPLACED`. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Scheduler fiber, time calculation, agent tools | `src/server/{scheduler,schedule-times,agent-schedules}.ts`, `src/quark-host/matter-tools/asks.ts` |
| Persistence, schemas, UI | `src/home/schedules.ts`, `src/sdk/{schedules,schedules-schema}.ts`, `src/renderer/settings/SchedulesSettings.tsx`, `src/ui/conversation/SchedulesPanel.tsx`, `src/ui/ScheduleEditor.tsx` |
