---
title: Requests and allowed actions
summary: Answer what waits for you and choose what agents may do as you.
---

![A request's path: an agent or a quark asks, Matter shows a card, you answer, and the asker hears](figure:request-path)

## What asks you

| Who | Asks before |
| --- | --- |
| A quark | An action such as a deploy, and the first time it wants to notify you. |
| Matter | An agent installs a quark from Git or onto another computer, replaces, switches or removes a quark, adds or removes a marketplace or a schedule, asks for a quark's secret, calls a tool behind an undecided allowed action for the first time, changes Remote access, pairs a device, or removes or updates a paired computer. |
| An agent | It uses a tool, in a [mode that asks](/docs/use/agent#what-it-may-do). It may also ask you a question. |
| An app from your MCP servers | A call that changes something, unless the conversation works on its own or you chose **Always allow …'s app**. In **Plan**, it can't change anything. |

## The waiting card

An agent's requests wait in a panel over its message box, one at a time. Its step says **Waiting**. When that conversation is out of sight, the request shows on a card at the top of Matter instead: what is asked, who asks and since when, and the whole command, file or question under it. You can answer it there. Until you've answered them all, the mark [beats as a pulsar](/docs/use/desktop#the-mark), and it moves into the card while one shows.

Requests that belong to no conversation, such as a quark's own, show on that card too. With several waiting, it shows one at a time, oldest first, and says how many more there are.

| Control | Does |
| --- | --- |
| The request's own button, such as **Install** | Says yes to what the card shows. |
| **Decline** | Says no. **…** adds a note for the agent, or says why, to tell it what to do instead. |
| **Open** | Goes to the conversation that asks. |
| **2 more** | Opens Matter's menu, where each one waits under **Needs you**. With the focus on the card, Left and Right step through them. |
| **×**, or Escape | Puts the card away. It says neither yes nor no: what it asked waits under **Needs you**. |
| **Cancel**, or Escape | Says no to a request you started yourself, such as with a button in a quark's window. |

Enter does not press a destructive action's button. A request waits until you answer it, whatever asked stops, or Matter's window reloads. When Matter isn't in front, it [draws you back](/docs/use/notifications#when-matter-isnt-in-front).

## Allowed actions

**Settings → Allowed actions** lists what agents may do as you, such as deploying, sending or spending. Each quark's actions start off. The first time an agent calls a tool behind an undecided action, Matter asks you on its own card (**Turn on “…” for …?**) before any of the quark's code runs: **Turn on and do this** turns it on and runs that call (**Turn on**, for a tool that asks you itself, whose own question follows), while **Keep off** keeps it off so agents can't ask for it again. You can change any switch here or on the quark's own page, and an enabled quark's name beside its icon opens its Settings page.

While one is on, a key shows under each message box. It opens the same switches where you are, and each acts at once. **Open in Settings** at the foot of that list opens this page.

| Section | Holds |
| --- | --- |
| **Matter** | **Let agents see Matter's windows** and **Change Matter's look**. |
| **MCP apps allowed without asking** | The servers you chose **Always allow …'s app** for. **Ask each time** takes that back. |
| Each quark | Its actions, each starting off. They go off again when an agent replaces the quark with one from somewhere else. Your own version of a marketplace quark keeps the ones it still has under the same name, and Matter's card lists them. |

An action that needs the quark set up says what's missing, with a link to set it up. A quark that's off still lists its actions: turn it on in **Quarks** to allow them.

### Let agents see Matter's windows

It starts on. With it on, agents can take pictures of what's on screen, Settings included, and the window flashes each time. Agents can open and close quarks' windows either way.

### Change Matter's look

It starts on too. With it on, agents can change the background, theme, dark or light and glass, choosing only what **Settings → Appearance** offers. Each change shows at once, and Matter says **Look changed** with **Undo**, which puts back how it looked before that change. Off, an agent's change is refused, and it tells you where to turn it on.

## Who can answer

You answer confirmations and change allowed actions in Matter itself. An agent may answer [its own subagent's question](/docs/use/agent#see-a-subagents-work); confirmations stay yours.

> [!WARNING]
> An installed quark is code that runs as you. Its windows run in the same place as the waiting card, so a quark's code could answer requests. Install only quarks you trust.
