---
title: Matter's agent
summary: Choose its engine, talk with it, give it files and gluons, and choose what it may do.
---

Choose **Ask Matter** in Matter's menu to talk with it. It builds, changes and fixes your quarks ([Ask your agent](/docs/make/ask-your-agent)), and uses their tools.

![A turn: you send, the agent works, a step that needs you asks over the message box, and it answers](figure:agent-turn)

## Talk with it

```text
Add Thursday's visit to Elm Street to my site visits.
```

| To | Do this |
| --- | --- |
| Send | Enter. Shift+Enter starts a new line. **Settings → Chat → Send with** can make ⌘Enter (Ctrl+Enter on Windows and Linux) send instead. On a phone or tablet, Return starts a new line and the Send button sends. |
| Dictate | Hold Option (Alt on Windows and Linux), speak, let go. Tap it twice to keep listening. The first hold offers to download the speech model, which keeps what you say on your computer. |
| Point it at a file or folder | Type `@` and part of its name. |
| Use a skill | Type `$`. |
| Use a command | Type `/` at the start of the box. **/plan** and **/side** are Matter's, the rest the engine's. |
| Quote part of an answer | Select the words, then choose **Quote**. |
| Reuse a message you sent | Press Up at the start of the box. |
| Find in the conversation | ⌘F (Ctrl+F on Windows and Linux). |
| See earlier messages | Scroll up, or choose **Show earlier** at the top. |
| Go back to a message | Point at the ticks down the left side, then choose one. |

Drafts survive restarts for the latest 100 conversations, including messages Matter refused. Older drafts are discarded. Closing a side question discards its draft. Reattach files after a restart.

## Connect your services

Open **Settings → Providers** and choose a computer, then the tab of **Claude**, **Codex** or **Antigravity**. Each tab starts with the account the engine uses. Your chat keeps its current engine.

A **connector** lets the agent use one app, such as Gmail. A **skill** tells it how to do a kind of task. A **plugin** is a package of skills, connectors or both. The same app can appear in both lists.

Search by name or description. The engine tabs, account and search field stay in view as you scroll. Your current items appear first, with ready ones at the top. Available items load underneath automatically, a few at first. Point at a description to read all of it and see where the item comes from. You can search installed items while the rest load. Codex’s available connectors can take about a minute the first time. After that Matter shows its saved list at once and refreshes it when it is more than a day old, or when you click **Refresh**. Press **Cancel** below the list to stop loading the directory. If the available items can’t load, press **Try again** there. You can also flip several switches in a row. Each switch moves immediately and shows dots while it saves. If a change fails, that row shows the error and you can try again.

- In **Connectors**, press **Connect** and approve access in your browser. Matter checks again when you return. A Codex switch turns a connector on or off on this computer. To disconnect an account, use **Manage in ChatGPT** or **Manage in claude.ai**.
- In **Plugins**, review the plugin and its marketplace before you press **Install**. Plugins can run code on the selected computer. Only install plugins you trust. If Codex will install one on your account, the confirmation explains that it can affect your other devices. Use the switch to turn a plugin on or off. Where the engine allows local removal, press the trash icon and confirm **Uninstall**. Check the computer name before you confirm. Removing a plugin can delete its settings.
- **Antigravity** shows the plugins you have installed. You add, sign in to and remove them in Antigravity itself: press **Open Antigravity**, which starts it in your terminal, and type `/plugin`. Then start a new chat, because one already open keeps the tools it started with.

Codex and Claude show the email they use on the selected computer when they provide it. Matter remembers recent lists on this device while you switch tabs or close Settings. If you switch accounts outside Matter, click **Refresh** to see the new address and connectors. Initials appear when a logo is unavailable.

If a chat already open doesn’t see the new tools, start a new one with that engine. Changes apply to the engine on this computer, including when you use it outside Matter.

## When it asks you something

The agent’s question shows as a card with choice rows. For one nonsecret question that takes your own words, type them in the empty message box, labelled **Or answer in your own words**. A message you had begun stays a message. Several questions, secrets and views without a message box keep their own-words field in the card.

- Where it asks one thing with a few choices, choosing one answers it. Otherwise choose, then **Send**, which waits until you have answered something.
- **Decline** tells the agent you won't answer.
- What you were asked and what you answered stay in the conversation, a question you left empty too. A password you typed doesn't.

A question Codex asks without waiting stays when its turn ends, and your answer is its next message. Pi asks in its replies. Answer it with a message.

## Stop it, or send now

- **Stop** ends what the agent is doing.
- A message you send while it works waits, or goes into the turn on [engines that take it](#where-engines-differ). One the engine holds for its next step shows dimmed with a clock, and **Stop** then reads **Send now**: it stops the agent and sends your message at once.
- Under a message that wasn't delivered, the pencil, **Edit**, puts it back in the box.

## Follow what it does

Open a step to see its details. Thinking is folded too. Finished steps fold above the answer.

**Settings → Chat → Tool activity** chooses how much shows: **Show all**, **Hide successful**, **Hide all** or **Answers only**. What failed or waits for you always shows.

When the agent needs you, such as an approval or an install, it asks over the message box, one thing at a time, with "1 of 3" while more wait. It says what, such as **Run a command**, and the exact command, file or quark. **Allow** and **Decline** answer it; **…** holds what else the agent offers, such as **Allow for this conversation**, and **Decline and say why…**. The first time an agent uses something a quark's allowed action covers, Matter asks you first, on a card of its own: **Turn on "…" for …?**, with the call in one line, where a file goes in full under it, its details under **Details** (the card says how many values a very long list leaves out), and every tool that stays on with it. **Turn on and do this** turns it on and makes that one call; **Keep off** keeps it off, and agents can't ask for it again. You can change it in **Settings → Allowed actions**.

For an edit, **Details** shows a coloured diff. Its file target is relative to the conversation's folder, with the file name in view. If the conversation is out of sight, it waits on [the waiting card](/docs/use/requests#the-waiting-card), where you can answer it too.

When a quark needs a password or a token, the card asks you for it. What you type goes to the quark, and the agent never sees it.

| Also in the conversation | What it is |
| --- | --- |
| A picture | One a step made or read. Choose it to see it large. |
| A quark's card | A chart or the like. Under its call on Claude and Codex; a row of its own in the turn, outside the fold, on OpenCode, Pi and Antigravity. |
| Subagents | Helpers the agent starts for part of a task. Open one from the line over the message box for its task, work and report. |
| Items from tools | Items its steps brought, such as a coding thread. Each shows once per reply, under the last call that brought it. |
| A code block | Its buttons, named as you point at them: **Copy** copies it, and **Wrap** breaks its long lines. **Settings → Chat → Wrap code** sets how blocks start. On a block of shell commands in the agent's answer, **Run** [runs it in Terminal](/docs/use/terminal#run-a-code-block-from-a-chat). |
| A page | A chart, a table to sort or a small calculator. **Open full size** shows it larger. It loads nothing from outside itself. On a phone or in a paired browser it works too, in the device's own font. |

The agent can carry on by itself after its answer, such as when a background command finishes. **Stop** ends it, and Matter [tells you when it's done](/docs/use/notifications#when-matter-isnt-in-front).

## See a subagent’s work

While helpers work, one line over the message box says so: "Running ·" and the helper's name when one works alone, or how many work, with the time. Choose the line to list them, and choose it again to fold the list. On a phone, swipe it down. Once all finish, the line counts how they ended, and choosing a count lists only those. Each helper also stays in the answer that started it, after a restart too. Its row says how its work ended, as its agent is told: **Finished** with the first line of its answer, or "No final reply"; **Waiting** with its latest update while work it started goes on; **Failed** with why, among them a step its permissions blocked, or work Matter couldn't confirm it took.

Choose a helper to read its conversation. The parent’s name takes you back where you were; Escape and the mouse’s back button do too. **×** stops a running helper, as does **Stop** in its view.

Any engine's agent can start a helper on any engine, its own included ("Ask Codex to review what you just changed"), and may answer that helper's question from your instructions. A helper can start helpers of its own: their rows are in its conversation, and what they ask still waits over yours. Every agent of the conversation can read and message any of its helpers; the conversation's own agent can stop any. You can answer first. Approvals and confirmations still wait for you.

A helper's message box changes its model, effort and permissions, as any conversation's. The permissions you pick are the helper's from then, even broader than the conversation that started it, until you pick again; no agent can change them. Until you do, a helper never has more than the conversation that started it.

## See a background command

A command the agent leaves running, such as a development server or a long test run, shows on the same line and in the same list. You see its first line and how long it has run. **Stop** beside it ends it, and Matter tells the agent you stopped it. It leaves the list when it ends. Only Claude says which commands it runs this way.

## Give it files and gluons

- **Files**: drop them on the conversation, paste them, or choose **Attach file** in the **+** menu. Up to 32 MB each.
- **Gluons**: choose **Add from a quark** in the same menu, or drag one in. The agent reads it with that quark's own tools, as it is now. A gluon is a live item from a quark: a terminal, a page, a device.
- Press a gluon to see it, then **Beside** to keep it beside the conversation while you work, or **Large** to open it over it. **×** closes the one in front.

## What it may do

Chosen in the first open, changed in **Permissions** at the foot of the message box’s picker. Quarks' own agents, in their windows, start the same way, unless the quark gives one that only reads.

An agent that works in a repository, such as a Code thread's, runs that repository's own agent setup: the hooks, plugins and MCP servers its branch brings. Open a pull request from someone you don't know with care.

| Choice | What it does |
| --- | --- |
| **Works on its own** | Goes ahead without asking. What Matter itself asks still waits for you. |
| **Decides when to ask** | Judges each step itself: most go ahead, some ask you, some it stops. |
| **Asks before each change** | Reads on its own, and asks before it changes anything. |

In **Asks before each change**, ordinary reads run without asking with OpenCode and Pi, files outside the conversation's folder among them, and with Antigravity inside it; Antigravity asks before reading a file outside. OpenCode still asks before reading files named `*.env` or `*.env.*`. Changes and commands still ask. What you allowed in Antigravity's own settings runs without asking there, in **Plan** too.

Whatever the mode, it uses a quark's tools that act as you only while you [allow them](/docs/use/requests#allowed-actions).

Your last model and effort choice for each agent starts its new conversations. If OpenCode cannot reach a model, its failure row offers **Choose another model**.

## The message box's controls

| Control | Does |
| --- | --- |
| **+** | **Attach file**, **Add from a quark**, and **Schedule…** a message. |
| The agent's chip, showing the engine's name, with its icon, model and effort where the engine gives them | What runs. Opens the picker: your starred models and the agents down its left, the agent's models with a search, the model's efforts beside them. What runs when you choose nothing reads **Default**. A model's star adds it to the starred list, for any agent. At its foot, **Permissions** for this conversation alone, with **Plan** last, whatever else the engine offers, and **Restart Claude** (or the engine's name), which starts it again on the same conversation. |
| The clock | Shows while the conversation has [schedules](#send-a-message-on-a-schedule), and lists them. |
| The key | Shows while an [allowed action](/docs/use/requests#allowed-actions) is on, and opens them. |
| The ring | How full the [context](#long-conversations) is, and your plan's limits. |

## Switch engines

Switch in the message box’s picker. Matter runs the engine you have installed, the first on your terminal's PATH. Where you have none, **Install** in **Settings → Providers** runs the engine's own installer; Pi's row gives the command to run. The row shows which program runs, with its version, and signs you in. The new engine catches up on the conversation, and a line marks where it took over.

| Engine | You need |
| --- | --- |
| **Claude** | A Claude account, or the API key Claude Code already uses. Matter does not ship Anthropic's SDK in its installer, so it downloads it from npm the first time you use Claude: "Getting Claude ready…", a one-time download, and a message you send meanwhile waits and goes once Claude is ready. |
| **Codex** | A ChatGPT account, or a provider Codex is already set up for. |
| **OpenCode** | The providers you connected in OpenCode: Matter runs it on your own OpenCode configuration and sign-ins. |
| **Pi** | A provider you sign in to in Pi. In **Settings → Providers**, Pi's tab shows the command that opens Matter's own Pi: run it, then type `/login` and choose a provider. Return to **Settings → Providers**, or choose **Check again** beside that command. Matter's Pi doesn't run a project's own `.pi` files. |
| **Antigravity** | A Google account. **Sign in** opens Google's sign-in page: paste the code it shows. Matter runs it on your own `agy` settings and sign-in, the ones `agy` uses in your terminal. Matter runs `agy` 1.5 or newer. |

### Where engines differ

| What | Engines |
| --- | --- |
| A message sent while it works can join its running turn. Elsewhere it waits for the answer. | Claude, Codex, OpenCode, Pi, Antigravity |
| A plan arrives as a card: reply to change it, or choose **Implement**. | Claude, Codex |
| **Compact** | Claude, Codex, OpenCode, Pi, Antigravity |
| **Fast mode**: faster answers, charged to extra usage, with a bolt by their time | Claude |
| **Side question** | Claude, Codex, Pi |
| **New chat from here** | Claude, Codex, OpenCode and Pi. Claude's and OpenCode's stay in the same folder. |
| Quarks' skills | Claude, Codex, OpenCode, Pi. Other engines read them with `matter_skill`. |
| Your own skills | All engines read `~/.agents/skills/<name>/SKILL.md`. Matter links them into Claude's skills folder at session start. |
| Apps from MCP servers | Claude, Codex |
| [Checks](#have-an-agent-keep-an-eye-on-something) on connectors | Claude, Codex |
| **Decides when to ask** | Pi, and some of the agents you add, ask before every command and edit. OpenCode edits in the folder and asks before commands. |

## Send a message on a schedule

1. Choose **+** in the message box, then **Schedule…**.
2. Write the **Message**, and under **Schedule** choose **At a time** with the time and its days, **Once** with a date and a time, or **Every interval** with the hours between runs.
3. Choose **Save**.

Once a conversation has one, the clock in its message box lists them. **Settings → Schedules** lists every conversation's, with **New schedule** at its top for Matter's own. Each row has a switch, and **…** with **Edit**, **Run now**, which sends its message once now without moving its next run, and **Delete**.

Each run arrives as your own message, marked with its schedule. Schedules run while Matter is open and awake: a run missed while Matter was closed, or more than two minutes late after sleep, is skipped, and the schedule says so. One set for **Once** still goes when Matter is next open, late. The agent can set one up for you too, on a card with **Add**.

## Have an agent keep an eye on something

Ask for a **check** in your own words:

- "Tell me when I get a new email. Check every 5 minutes."
- "Keep an eye on my pull requests and tell me when one needs me."
- "Tell me when the price on this page changes." with the page's address

The agent sets it up and shows one card, with what it reads and how often. Press **Start**. From then on Matter looks by itself, at most every 5 minutes, without starting the agent, and wakes the agent only when there's something new. A check can only read.

What it can read depends on the agent:

| Agent | Your quarks | Connectors, such as Gmail |
|---|---|---|
| Claude, Codex | Yes | Yes, those of its own account |
| OpenCode, Pi, Antigravity | Yes | Not in a check. The agent can still use its own in a chat. |

Every agent's check can also read public web pages. Such a check reads web pages alone, never your quarks or connectors too, so nothing of yours can reach a site. The card shows each page's whole address, and Matter asks the site nothing until you press **Start**. Any change to such a check, or a restart by its agent, shows you a card first. A check gets a page as anyone would: without your sign-ins, and before any script in it runs. Where a site refuses that, or shows what you want only once its scripts run, the agent can look for itself on a schedule instead, which costs a turn each time.

If a look fails, or something it reads changes, the check stops and says why. Its agent fixes it and tells you, or shows you a card first. You can also press **Restart** in **Settings → Schedules**, which lists checks with your other schedules. Sites go down for a while by themselves, so a check that reads a web page goes on through failed looks, says so in **Settings → Schedules**, and stops only after about six hours of them. If you move the conversation to another engine, its checks on the first one's connectors stop.

## Long conversations

An engine holds only so much of a conversation, its context. Choose the ring, then **Compact**, to summarise it and make room.

Writing to a conversation over 200,000 tokens that has been idle an hour, Matter suggests **Compact and send** first, since the engine may read it all again at full cost. **Send anyway** skips it.

## When your plan's limit is reached

The conversation says **Limit reached**, with the time it resets when the engine says, and goes on by itself then. **Cancel**, writing to it or switching engines stops that. With no reset time, it waits for you.

To have another model try to take over at once, choose it beforehand in **Settings → Providers → All agents → Fallback model**.

## Settings for the agent

| Setting | Does |
| --- | --- |
| **Settings → Providers → All agents → Continue interrupted work** | Chooses whether active chats pick up automatically after Matter or a quark quits, updates, restarts, or crashes (**Always**, **Updates & restarts**, or **Ask first**). Repeat crashes and work over a day old always offer **Continue** instead. |
| **Settings → Providers → All agents → Quick answers** | The quick model quarks use for titles and commit messages. |
| **Settings → Dictation** | The key to hold, or off, and the speech model. |

## Ask on the side, or branch off

- **Side question**, in a finished answer's **…** menu, opens a panel beside the conversation with everything up to its last finished answer. It only reads. **Quote in chat** brings an answer into your next message, and closing the panel deletes it.
- **New chat from here**, in some quarks' agents (Projects, for one), starts a new chat with everything up to that answer. After an hour, **New chat from a summary** starts from a short summary instead, which uses less of your limit.

Projects keeps a main conversation and separate chats. Its agents can use [subagents](#see-a-subagents-work) for smaller tasks. In its side list, stepping dots mean working, **Needs you** marks a wait, a failure dot shows its reason on hover or focus, and a dot with a time marks an unread finish.

## Apps from your MCP servers

An MCP server you added to your engine can show an app under a step. Before a change it asks as the conversation's mode does, and in **Plan** it changes nothing. **Always allow …'s app** stops it asking, and **Ask each time** on the server in [Allowed actions](/docs/use/requests#allowed-actions) takes that back.
