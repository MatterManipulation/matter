# Schedules

A [conversation](../glossary.md#conversation) can send itself a message: at a time on chosen days, once at a day and time, or every interval of hours. The person sets them in one dialog, from the conversation or from Settings → Schedules, which lists every conversation's; an agent can ask for one. The dialog's days sit together under the time, in one row down to 360 pixels wide.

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

`last` changes only after the outcome is saved. A crash or failed save can leave the previous value.

## Rules

- **A run is recorded before it goes,** so a crash never sends it twice, and a handled run is never sent again (`run`, `src/server/scheduler.ts`).
- **A run goes within two minutes of its time (`MISSED_MS`), or is skipped, saying so.** One due before Matter started is skipped however recent. One waiting for its quark goes once the quark settles, however late.
- **A schedule belongs to one conversation's exact record.** For a [quark's agent](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent) that is one life of it: a record that went or was made again is refused (`AGENT_REPLACED`), and deleting the agent deletes its schedules.
- **An agent changes only its own conversation's schedules, through a [card](../glossary.md#card) the person accepts.** What the card showed is what is saved, over what it showed was there (`src/server/agent-schedules.ts`). Running one now asks no extra card: its message is one the person approved. When the engine asks before the call, that approval quotes the schedule's name: its message's first line, as Settings shows it. There is no separate name field. Otherwise only Matter's trusted window changes them (`matterAgent.schedules`).

- **Every scheduled message is headed Scheduled,** with its repeat while its schedule exists, above the message rather than hidden beside its time. Run now and timed runs share this heading and each starts a turn of its own. Tool answers name the schedule; IDs are references for later calls.

## Why it is shaped this way

- **A run goes at its time, once, or is skipped.** A plain rule, with its loss stated, replaced catch-up runs, retries, clock-change hooks and crash de-duplication. Cost: a run found more than two minutes late, as after sleep, doesn't go unless it was already waiting for its quark, and one cut off as the agent process ended may not have gone. ([decision](../decisions.md#a-scheduled-run-goes-at-its-time-once-or-is-skipped))
- **A schedule stores its rule and the slot its runs come after,** and its next run is worked out from them by the computer's clock, with no zone stored (`src/server/schedule-times.ts`). A handled slot never comes back. Turned down: storing the next due time. Cost: travel moves a run. ([decision](../decisions.md#a-schedule-stores-its-rule-and-the-slot-its-runs-come-after))
- **An agent asks, and the person says yes.** Cost: each add, change or removal by an agent waits on a card. ([decision](../decisions.md#an-agents-schedule-needs-the-persons-yes))
- **An agent does what the person's row does, as T3 Code's agents do:** one tool adds a schedule or, given its ID, changes only the fields it names (off pauses, on resumes), and one runs it now. Run now has no card, since it sends a message the person already approved and changes no schedule. ([decision](../decisions.md#an-agent-changes-pauses-and-runs-its-schedules-as-t3-codes-do))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| Matter was closed at the run's time | "It didn't go: Matter was closed then." | Skips the run |
| The computer slept through it by over two minutes | "It didn't go: the computer was asleep then." | Skips the run |
| Its quark is off, or the run didn't reach the conversation | "It didn't go", with why | Skips it |
| The agent process ended as the run went in | "…so it may not have gone." | Never sends it again |
| `schedules.json` can't be written | "Matter couldn't save its schedules." | Sends no run until a write works, trying each minute (`LOOK_MS`) |
| An enabled one-off set for a time gone | `SCHEDULE_PAST` | Refuses it |

## Reference

<details>
<summary><b>The kinds, and what <code>after</code> holds</b></summary>

| Kind | Set by | Runs | `after` holds |
| --- | --- | --- | --- |
| Once (`once`) | The person, or an agent through a card | At a day and time, then the schedule is off | A reading of the clock, with no zone |
| At a time (`days`) | The same | On chosen weekdays at a time. Every day is all seven. | A reading of the clock |
| Every interval (`hours`) | The same | Every 1 to 168 hours from when it was set | An instant on its grid |
| Continue at reset (`reset`) | Matter, when a usage limit ends a turn and no fallback takes it over, or the person from the limit's notice | "continue", once, at the instant the limit resets, only while that turn is still the conversation's last and on the same engine | An instant |

Continue at reset can't be changed (`SCHEDULE_FIXED`), only removed, one per turn (`SCHEDULE_EXISTS`). Its reset time and engine come from the conversation's record of the failed turn (`matterAgent.schedules.continueAt`, `src/server/agent-handlers.ts`), never from the window. [Turns](agent-turns.md) owns usage limits.

`after` moves past each slot handled and past now. Switching a schedule on, or giving it another repeat, starts it from now. The rules are `ScheduleRepeat` (`src/sdk/schedules-schema.ts`) and `ResetRule` (`src/sdk/schedules.ts`).

</details>

<details>
<summary><b>The timer and a run's ID</b></summary>

One fiber runs every schedule (the `Scheduler` service): it sleeps on the Clock to the next due run, at most a minute (`LOOK_MS`), so a wake from sleep or a moved clock is seen within a minute; a change, or a quark that starts or stops, wakes it to look. Runs start once main's done notices listen (`start`, called by the start layer in `src/server/server-graph.ts`). Changes are written one at a time, and a run checks it is still due, and records itself handled, in the same turn, so a run whose schedule changed meanwhile is let go (`still`).

Each run is a fiber of the service's scope. Its handled-slot save and final outcome note are protected from interruption. Preparation and submission stay interruptible, with their quit handler attached before either begins, so no wait on the agent holds quit open. A run Matter quits on its way is never sent again, and its `last` says it was skipped: before it was sent, or while it was sent, when it may not have reached the conversation. A crash leaves no such account. Its handled slot stays handled even if its message never went. Once handed to the agent, a run goes even if its schedule is switched off.

A time the clock springs past runs at the first moment after it, and one it falls back through runs once (`dueOf`, `schedule-times.ts`).

A run's ID is its schedule's ID and its slot (`occurrenceOf`). Run now's is its schedule's ID and a new UUID (`<id>@now:<uuid>`), one per press: it moves no slot, so the schedule's next run stays, and a second press is a second run (`runNow`, `src/server/scheduler.ts`). It goes while the schedule is off too, its outcome is the schedule's `last` as any run's, and it isn't recorded before it goes, as nothing sends it again. Continue at reset's has none (`SCHEDULE_FIXED`), and none goes while runs can't be recorded (`SCHEDULES_UNSAVED`). Matter's trusted window asks for it (`matterAgent.schedules.runNow`), and so does an agent of the schedule's own conversation (`matter_schedule_run`), unasked. It goes in as the person's message under that ID, marked `schedule`, in a turn of its own, waiting until any running turn ends (`SessionMessages.scheduled`, `src/agent/engine-session/messages.ts`). The engine reads "Schedule \<id\>, which the person set, sends this: …" (`src/agent/turns/state.ts`).

</details>

<details>
<summary><b>A quark agent's schedules</b></summary>

The window sets one on the record it shows (`address` beside the snapshot `matterAgent.conversation.snapshot` answers). A run reaches that record, opening the agent as its quark would (`prepare`). Whether it can go is `readinessOf` (`src/server/scheduler.ts`):

| The quark | The run |
| --- | --- |
| Running | Goes |
| Starting or stopping, while Matter's host runs | Waits until it has settled, asked again each minute, however late |
| Off, stopped, not installed, or settling with the host down | Skipped, saying why |
| Its agent's record went | The schedule is deleted (`collect`) |

</details>

<details>
<summary><b>The page, the dialog, agents' tools and the file</b></summary>

Settings → Schedules lists every conversation's schedules (`SchedulesSettings`, `src/renderer/settings/SchedulesSettings.tsx`); a conversation's clock, in its message box's row while it has one, lists its own (`SchedulesButton`, `src/ui/conversation/SchedulesPanel.tsx`). Both draw each as one row (`ScheduleRow`, `src/ui/ScheduleRow.tsx`): its message on one line; how it repeats (`repeatText`) and "Next run in 2h" (`nextRunText`), or Paused while off; the reason its last run was skipped; on the page, its conversation, which a press opens; a switch; and a menu with Edit, Run now and Delete. Continue at reset's offers only Delete.

One dialog edits a schedule (`ScheduleEditor`, `src/ui/ScheduleEditor.tsx`): Message, Schedule (At a time, Once, Every interval) with that kind's fields, Enabled, Cancel and Save. It opens from the + menu's Schedule…, the clock's New schedule and a row's Edit, writing to that conversation; Settings' New schedule writes to Matter's own, and says so. Saving holds it until main answers, and a refusal stays in it. A side question has no schedules.

Agents have four [tools](../glossary.md#tool): `matter_schedules`, `matter_schedule_set`, `matter_schedule_remove` and `matter_schedule_run` (`MATTER_TOOLS`, `src/sdk/matter-names.ts`), answered by `agentSchedules` in `src/server/agent-schedules.ts`. The agent's conversation is read from the caller as it calls.

Listing and running now go unasked; run now answers `sent`, or why its run was `skipped`. Adding, changing and removing ask on Matter's card, which shows the message and when in the form's words (`repeatText`); a change shows each changed field beside what it was, and one that only flips the switch reads Pause or Resume (`scheduleChangeCard`). Only the fields an agent gives change. A change or removal is refused if the schedule's message, repeat or switch changed since the card showed it (`SCHEDULE_CHANGED`), and Continue at reset can't be changed (`SCHEDULE_FIXED`), both before a change is asked. An agent outside Matter has no conversation (`SCHEDULE_NO_CONVERSATION`, `src/quark-host/matter-tools/asks.ts`).

The file is `<home>/schedules.json`, owned by main through the `Schedules` service (`src/home/schedules.ts`). Each change is written before it is kept, one at a time, so a write that fails changes nothing.

</details>
