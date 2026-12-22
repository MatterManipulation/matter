---
title: What agents get
summary: Tools available to agents connected to Matter.
---

Matter's agent, quarks' own agents and [outside agents](/docs/connect/outside-agents) get the same tools, under the same allowed actions. [Matter's tools](/docs/reference/matter-tools) has each one in full.

## What they're told

Matter's instructions tell every agent to:

- start with `matter_windows` for what you see, and `matter_quarks` for what's installed
- use an installed quark's tools over others for the same job, and read its skill first
- leave allowed actions, confirmations and Settings to you
- build a quark when you want Matter to keep doing something no quark does, and read `matter_quark_guide` first

## Quarks' tools

Each running quark's tools are listed beside Matter's, named `matter_<quark>_<method>`, such as `matter_reading-list_add`. A failure the agent can act on answers `{ ok: false, code, message, guidance? }`.

When a quark is installed, updated, removed or turned off, Matter tells every connected client that its tools changed. A client that lists them again, as Claude Code does, has the new tools as its own. One that doesn't reaches them with `matter_quark_operations`, which lists a quark's operations, and `matter_quark_call`, which calls one.

## Your skills

Put your own skills in `~/.agents/skills/<name>/SKILL.md`. Codex, OpenCode, Pi and Antigravity read them there. When a Claude session starts, Matter links each skill folder into Claude's skills folder (`$CLAUDE_CONFIG_DIR/skills` or `~/.claude/skills`) without touching existing entries.

## Matter's tools

| For | Tools |
| --- | --- |
| Quarks | `matter_quarks`, `matter_log`, `matter_skill`, `matter_gluons`, `matter_quark_operations`, `matter_quark_call`, `matter_quark_restart` for one that failed, `matter_quark_switch` to turn one on or off on your card |
| Windows | `matter_windows`, `matter_window_open`, `matter_window_close`, `matter_window_read`, `matter_screenshot`, `matter_record` to record one window as a video |
| Building | `matter_quark_guide`, `matter_quark_install_folder`, `matter_quark_source`, `matter_quark_upstream` |
| Installing | `matter_quark_install`, `matter_marketplaces`, `matter_marketplace_add`, `matter_marketplace_remove`, `matter_quark_remove` |
| Pages and schedules | `matter_html_preview`, `matter_html_render`, `matter_schedules`, `matter_schedule_set`, `matter_schedule_remove`, `matter_schedule_run` |
| Secrets | `matter_secret_request`: you type the secret on a card, and it goes to the quark, never the agent |
| Tasks | `matter_task`, `matter_task_cancel` |
| Remote access | `matter_remote_access`, `matter_remote_access_set`, `matter_remote_access_pair` |
| Computers | `matter_computers`, `matter_computer_add`, `matter_computer_rename`, `matter_computer_remove`, `matter_computer_update` |
| Look | `matter_appearance`: the background, theme, dark or light and glass, and what's installed to choose from; a change applies at once, with **Undo** for you |
| Agents | `matter_engines`: the agents you have, their models and options, for a subagent or a quark's agent |
| Helpers | `matter_subagent_start`, `matter_subagent_send`, `matter_subagent_stop`, `matter_subagent_answer`, `matter_subagent_read`, `matter_subagent_wait`; only in Matter conversations |

- `matter_screenshot`, `matter_record` and `matter_window_read` need **Let agents see Matter's windows** (including agents on your other computers when `matter_screenshot` names one with `on`). A window being recorded says Recording, with Stop; turning the allowed action off ends the recording and deletes it.
- A change by `matter_appearance` needs **Change Matter's look**, including from your other computers when it names one with `on`.
- With `on`, agents can also reach another paired computer to list or call its quarks, open one of its quarks' windows here, read its engines, start a helper there, take a screenshot, change its look, or install a quark from Git or a folder. Every install on another computer asks on that computer's card before anything builds or runs, and cannot replace an existing quark.
- Agents can't open or close Settings, the Marketplace or Matter's conversation.
- An outside agent has no conversation in Matter, so it can check a page but not show one, and keeps no schedules.

## When a call waits for you

![The agent calls a tool that needs your yes, Matter answers with a task, you answer the card, and the agent gets the result](figure:task-wait)

On an agent's first direct call of a tool behind an undecided allowed action, Matter shows its own card (**Turn on "…" for …?**) before any of the quark's code runs, answering with a task while it waits. Once you choose **Keep off**, or turn an action off in Settings, Matter refuses its tools before the quark's code runs. A call also answers with a task as soon as it asks for your yes, and a call its quark allows more than 30 s answers with one once it has run 30 s. The task is `running`, `waiting` for you, or its result. If you decline with a note, the agent gets the note.

## What no tool does

None of Matter's tools changes a setting or an allowed action, answers a confirmation, clicks or types in a window, or reads a quark's secrets.
