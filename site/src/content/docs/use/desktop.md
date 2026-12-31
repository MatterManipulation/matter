---
title: The desktop
summary: What the mark shows, what Matter's menu holds, and how windows tile, float and minimize.
---

![The mark at the start of your windows' top headers, its menu below, and minimized windows at the bottom](figure:desktop-parts)

## The mark

The swirl of particles at the start of the top row. Click it, or tap ⌘ twice (Ctrl on Windows and Linux), to open Matter's menu.

| Shape | Means |
| --- | --- |
| A spiral galaxy | Matter is at rest. |
| A black hole | An agent is working, Matter's own or a quark's. |
| A still pulsar, its light beating every two seconds | Something waits for your answer. |
| A flaring star | Dictation is listening. |

| Colour | Means |
| --- | --- |
| Your theme's accent | Nothing needs you, or dictation is writing what it heard. |
| Warning | Something waits for your answer, a quark needs setting up or reports a problem, or a notification is unseen. |
| Danger | Dictation is listening, or a quark has failed and nothing waits for your answer. |

Something to tell you or to ask you shows on a card at the top of Matter. The mark leaves its place, opens in the card, and goes back once the card has gone. It does the same when you open the menu.

A dot beside the mark means updates are waiting for Matter, quarks or agent programs. Change the mark's size with **Galaxy size** in **Settings → Appearance**.

## Matter's menu

Conversations that need you, failed or are working appear above the quark tiles, grouped under **Needs you**, **Failed** and **Working**. Each row names its conversation and shows how it stands with how long: **Pending approval**, **Awaiting input** or **Needs setup** under **Needs you**; **Failed** under **Failed**; and **Working**, **Connecting**, **Waiting** (when waiting on helpers, background work or a quark's task) or **Plan ready** under **Working**. Click a row to open the conversation. A request that belongs to no conversation has a row under **Needs you** too: click it for its card. **Show N more** reveals the rest after six rows. Finished conversations leave this list.

A tile for each quark with a window: click one to open it. A lit tile is open, and a tinted one needs you. Type to [search Matter](#search-matter).

When something needs you, a line at the top says what, with one button:

| Button | Does |
| --- | --- |
| **Answer** | Opens what waits for your answer. |
| **Open** | Opens what your newest notification is about. |
| **Set up** | Opens the settings a quark needs. |
| **Start again** | Starts a failed quark again. |
| **See why** | Opens the page of a quark that can't run or can't show its window. |
| **Restart quarks** | Starts your quarks again after they failed together. |
| **Review** | Shows [updates](/docs/start/install#updates) on your computers. |

The bottom row holds how [windows](#windows) sit, then **Ask Matter** ([Matter's agent](/docs/use/agent)), **Settings**, **Marketplace** and **Search**.

## Search Matter

Press ⌘K (Ctrl+K on Windows and Linux). It finds your quarks, what they list (such as terminals), what they can do (**New terminal**), themes, backgrounds, layouts and every setting. In a terminal, Ctrl+K stays the shell's.

| To | Do this |
| --- | --- |
| See where you went lately | Open it with nothing typed. |
| Show one kind only | Pick it from **All**. |
| Open or run a row | Enter. |
| See a row's other actions | Tab, or → at the end of what you typed. |
| Close it | Escape, twice from a row's actions. |

A quark's item opens in the window of that quark you used last. A quark with a search of its own adds a row at the end of **Items** that searches it for what you typed.

## Settings

⌘, (Ctrl+, on Windows and Linux) opens **Settings**.

- **Settings → You** holds what you tell your agents about yourself: your name, what you do and whether you write code.
- **Settings → Providers** has a tab for each agent, with its sign-in, connectors and plugins. Its **All agents** tab holds what applies to all of them, with the less-used choices under **Advanced**.
- **Settings → Skills** lists the [skills](/docs/use/skills) agents get: yours, from `~/.agents/skills`, and your quarks'.
- **Search settings** finds a row by its name or by what it does: "24-hour" finds **Time format**.
- **Restore defaults**, at the top of **Settings → General**, puts back every setting you changed, after listing them. It shows only once you've changed one.
- Rarely changed rows fold under **Advanced**. Search finds them too.
- **Settings → General → Shortcuts** groups commands under Matter and each quark's name, with their keys, and **Matter's menu**, which ⌘ tapped twice opens (Ctrl twice on Windows and Linux). Click a command's keys to give it new ones. When two commands that could both answer share keys, the one you set last runs: the other's row says so, with **Undo**.
- **Settings → About** holds Matter's version and updates, whether the `matter` and `matter-quark` commands are on your terminal's `PATH`, what leaves your computer, open-source licences, and links to the source repository, bug tracker and private vulnerability reporting.

## Windows

Matter has no title bar of its own. Tiled windows run to the top, with the mark at the start of their headers. Drag empty space in that row to move Matter. In **Floating**, or when a header doesn't fit, a plain strip takes its place.

Each window's header ends with **Minimize**, which sends it to the bar at the bottom, **Focus**, which makes it fill the area (**Restore** or a double-click on its title puts it back), and **Close**. A quark's window also has **?**, **About this quark**, which opens its page in Settings.

| Arrangement | How windows sit |
| --- | --- |
| **Main + stack**, **Two columns**, **Three columns**, **Four panes** | They share the area. More windows than panes go into the last pane, as tabs, each with its icon. |
| **Floating** | You place them. A window moves by its title and resizes from any edge or corner. |

- Drag a divider to resize the panes on either side.
- In a shared layout, drag a window's title onto another to swap them, or press Option with an arrow key (Alt on Windows and Linux) on a focused title.
- ⇧⌘D (Ctrl+Shift+D on Windows and Linux) sends every window to the bar, and brings them back.

Agents can open, arrange and close your quarks' windows too, but not Settings, Marketplace or the conversation.

Matter's window reopens where you left it, with your quark windows in place.
