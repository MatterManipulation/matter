---
title: Skills
summary: Tell agents when to use your quark and how to work with it.
---

A tool's description covers one tool. A skill covers the quark: the order of the work, which tool to call first, what to check before acting. A quark can also hold only `skills/`, with `quark.json` and `icon.svg`, and no backend or UI.

![The build checks and packages a SKILL.md; agents discover it natively or with matter_skill, then read its body when needed](figure:skill-reach)

## Write one

The `gluons` example's `skills/notes/SKILL.md`:

```markdown
---
name: notes
description: Use when the person asks about their notes, or a message or list holds a Notes gluon (kind pinned-note) whose note you need to read.
---

# Notes

A gluon of kind `pinned-note` names a note by its id, and carries no more than its title: read the note with this quark's `note` tool. A note that was deleted answers `NOTE_NOT_FOUND`; say so rather than guess what it said.

To find a note by its title, search this quark's gluons with `matter_gluons`. Its `add` tool adds a note and shows it under your call, where the person opens it.
```

The description says when to use it, and when not to. Agents read the body only when the work calls for it. Reference files can sit beside `SKILL.md`.

The build refuses a skill that breaks these:

- One folder per skill, `skills/<name>/SKILL.md`, whose `name` is the folder's name.
- A one-line `description`.
- `matter-<id>:<name>`, the skill's name on Claude and Codex, at most 129 characters.
- No `plugin.json` anywhere in `skills/`.

## How agents find it

| Agent | Gets the quark's skills |
| --- | --- |
| Claude, Codex, Pi and Antigravity inside Matter | Natively, beside the person's skills at session start. Restart for changes. |
| OpenCode inside Matter | Natively, through its configuration. It rereads changed skills during the session. |
| Outside agents | On demand: `matter_skill` lists them all, each with when to use it, and reads any one. |

Matter's instructions tell every agent to read a quark's skill before it first uses the quark's tools.

Your own skills live in `~/.agents/skills/<name>/SKILL.md`. Codex, OpenCode, Pi and Antigravity read that folder directly. When a Claude session starts, Matter links each skill folder there into Claude's skills folder (`$CLAUDE_CONFIG_DIR/skills` or `~/.claude/skills`), removes dead links pointing into `~/.agents/skills`, and leaves existing folders and other links alone.

## Where else to say it

| Text | Read by |
| --- | --- |
| `description` in `quark.json` | People on the **Overview**, and agents in `matter_quarks` |
| `guides` in `quark.json` | People, as up to five how-tos on the **Overview** |
| A tool's `description` | Agents choosing a tool |
| A failure's `guidance` | Whoever just hit that failure |
