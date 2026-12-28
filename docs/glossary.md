# Matter's words

The words Matter's docs and code use in a sense of their own, each in a line or two. The name in the code follows where it differs. A page links here the first time it uses one.

## What you see

### quark

A small app inside Matter: a to-do list, a terminal, a browser. It owns its data, its windows, its settings and the tools agents use on it. Matter runs it and draws it. Its rules are the [quark contract](quark-contract.md).

### gluon

A live item one quark offers and others can hold: a task, a file, a page. Wherever it is held (another quark's window, a message to an agent), its owner draws it and keeps it current. See [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md).

### window

A quark's or Matter's own window on Matter's desktop. All of them are drawn inside one operating-system window, which the docs call **Matter's page** when the difference matters (the renderer, in Electron's words).

### pane

A place in Matter's tiled layout of windows, where windows share the space as tabs (`WindowTile`, `src/renderer/window-layout.ts`).

### card

A panel Matter draws, of three kinds. A request's card, where a question waits for the person. A tool's card, a quark's own component showing a call's progress or result in a conversation (the raw answer stays in the call's details). Claude and Codex put it under the call; OpenCode and Pi give it a row of its own in the turn, outside the fold. A notice card under Matter's [mark](#mark), such as the install card. A page says which kind at its first use.

### mark

Matter's mark: the streams of particles at the start of the title row, the top row of windows' headers (after a Mac's traffic lights), shaped by what Matter is doing (at rest, the agent working, something waiting for the person, dictation listening). A click opens Matter's bar, its menu under the search box, and cards for installs and notices hang under it. `Nucleus` in the code (`src/renderer/Nucleus.tsx`).

### search box

The box Cmd+K (Ctrl+K) or a click on the [mark](#mark) opens, which finds Matter's places and each quark's items and asks Matter; the bar's field. `Palette` in the code.

### allowed action

Something a quark's tools may do as you (send, deploy, delete). Each starts off. Turn it on in **Settings → Allowed actions** (or the quark's own Allowed actions tab), from the key under a conversation, or on Matter's card when an agent first calls one you haven't decided; **Keep off** there keeps it off, and no agent can ask for it again. `permission` in the code and in `quark.json`.

### request

A question answered in Matter's own page: an approval, a confirmation, a secret to type. A quark's backend or an agent can raise one and can't answer it. It waits on a card until it is answered or what asked stops. `confirmation` in the code.

## Where things live

### home

Matter's folder on disk: everything it keeps (installed quarks, conversations, settings, logs, its own downloaded versions). `MATTER_HOME` points a run at another one. See [The home](architecture/home.md).

### installation

One install of a quark, with an ID of its own. Its secrets and allowed actions are kept under it, so removing a quark and installing it again starts with none. Its data is kept under the quark's own ID, where a reinstall finds it. An update keeps the installation.

### package

A built quark, ready to run: `quark.json` with what the build derived, and the built files in `matter/`. Named by a hash of its contents, its **revision**.

### revision

A hash of a built package's contents. A quark that changes has another revision; its [installation](#installation) stays.

### workshop

The folder in the home where agents write quarks: `<home>/workshop/<id>/`.

### marketplace

A Git repository that holds quarks to install: one at its root, one in each top-level folder, or a list of repositories, each one quark, each followed on its default branch or pinned to a commit. Matter's own is a list pinned whole, which its repository publishes, signed, to Matter's site.

### kit

What a quark is written, built and tested with: the packages `@matter/sdk`, `@matter/ui` and `@matter/testing`, and the `matter-quark` command. It ships inside Matter, so a quark's repository needs no checkout of Matter. See [How a quark is built and tested](architecture/kit.md).

### contract package

`@matter/<quark>`: the part of a quark other quarks may use, from its `public/` folder.

### provider and consumer

A quark that offers something to other quarks is a provider; a quark that uses it is a consumer. Every such use is optional: a consumer keeps running without its provider.

### binding

The live line between two things that Matter set up and can cut: between a quark's own UI (its windows, its own settings pages and its cards) and its running backend, or between a consumer and its provider. When either end goes, the binding goes. A consumer joins its provider again once that one runs and still fits; a quark's own UI is bound again when it starts, or at **Reload** after a lost one. The settings rows Matter draws for a quark use a port of their own: a failure there marks the affected field and cuts no binding.

## What runs

### main

Matter's server: the program that owns installs, secrets, requests and every other process, and runs no quark code. The app's own process, Electron's main, is the shell: it owns the window and the desktop, and starts the server ([Processes](architecture/processes.md)).

### host

The part of main that starts and stops quarks and passes every call between them, their windows and agents. `QuarkHost` and the services beside it (`Router`, `Bindings`, `CallAgents`, `Gluons`, `QuarkStates`) in `src/quark-host/`.

### run

One life of a quark's process, from start to stop. Starting a changed or failed quark again makes a new run; nothing from the old one is acted on.

### slot

The host's holder for one quark: its phase (off, starting, ready, stopping, failed), the process it holds, and the lane its start and stop take one at a time. `Slot`, kept by `QuarkSlots` in `src/quark-host/quark-slot.ts`.

### group

A process and everything it started, ended as one: a process group on macOS and Linux, a Job Object on Windows (`src/process-group.ts`). Every process Matter keeps running leads one and is recorded in `<home>/processes.json`, so the next start can end what a crash left. See [What runs where](architecture/processes.md).

### service

What a quark's backend offers: **methods** to call and **state** to watch, declared once with their shapes. A window, an agent and another quark all reach the same methods.

### member

One named part of a [service](#service): a method to call, or a state to watch. In `defineService`, a bare schema is a state member and anything else a method (`src/sdk/service.ts`).

### tool

A method an agent may call. Matter serves it on the endpoint as `matter_<quark>_<name>`. `operation` in the manifest.

### live state

A value in a quark's backend that windows follow: the window gets the whole value once, then each change. `State` in the SDK.

### watch

One subscription to a state member, for a quark's UI or a quark that uses it: the whole value first, then each change, until it is closed. Main names each one. `Watch` in the channel's requests. The gluon hub's watch, which keeps a [gluon](#gluon)'s description current, is a separate thing.

### frame

One message of a [watch](#watch): the whole value as frame 0, then one frame per change, numbered, carrying its [operations](#operations). `LiveFrame`. Electron's "main frame", on [What is trusted, and by whom](architecture/trust.md), is another thing: Matter's page itself.

### operations

What one change did to a state, as the delta engine records it: a field set or deleted, text appended or cut, items spliced in or out, an array reordered, or the whole value replaced. The window applies them to the value it holds. `Op`, `src/state/delta/`.

### pick

The part of a state a component takes with `useLive(ref, select)`. The component redraws only when its pick changes.

### web surface

A real web page a quark shows in one of its windows, such as a browser quark's tab. Matter holds the page apart from itself; the quark decides everything a browser decides.

### port

What a quark's UI reaches its own backend through: its calls and its [watches](#watch), by way of main. A quark's run has one on Matter's page, and a new one at each **Reload**, shared by its windows, its own settings pages, its cards and the gluons it draws. The settings rows Matter draws for a quark use a port of their own. `QuarkWindowPort`, made by `windowPort` (`src/renderer/window-port.ts`).

### endpoint

Matter's one door for agents: a local MCP server (`/mcp`) on this computer, behind a token. Matter's own agent, quarks' agents and agents outside Matter all come through it. See [The endpoint](architecture/endpoint.md).

### task

A tool call that answers its agent before its result is ready. It is waiting for the person on a request, or its method allows more than 30 seconds and it is still running after them. An agent in Matter is told when it ends, unless it cancelled the task itself or Matter quit; an outside agent asks with `matter_task`.

### relay

`matter mcp`: the command an outside agent runs, which carries its messages to the endpoint.

### loader

The first code that runs when Matter opens, and the only code a code update never changes: only a new app brings a new loader. In an installed Matter it picks the newest version on disk that is signed by a key it trusts, may run here by its one rule (platform, Electron, loader, and the home's format on disk) and hasn't failed its starts, and runs it; otherwise the app's own, by the same rule. When nothing may run, it refuses the home unchanged. `src/shell/boot.ts`, `src/updates/eligible.ts`.

## Agents

### engine

The agent program a conversation runs on: Claude Code, Codex, OpenCode or Pi. Matter starts the person's own, or runs its installer for them; the engine does the thinking.

### driver

Matter's adapter to one engine: it turns the engine's own protocol into the one shape the rest of Matter reads.

### conversation

What you and an agent have said and done. It outlives the engine: switch engines and the next one reads what was said.

### journal

The one file Matter keeps a conversation in (`transcript.jsonl`): every message, step and answer, in order, whichever engine wrote it.

### session

One conversation on one engine: the engine's own memory of it, which Matter resumes when it can. `EngineSession`.

### turn

One run of an agent's work, begun by a message and taking in the messages sent into it meanwhile, until it answers, is stopped or fails.

### mode

How freely an agent works: on its own, deciding when to ask, asking before each change, or read-only. The person chooses among the ones their engine has; some engines have fewer, or ask more often.

### steer

To send a message into a turn that is already running. It joins that turn only if the engine says it took it; otherwise it waits for a turn of its own.

### fork

A new conversation that starts from another's history, cut at a finished turn by the engine itself. **New chat from here** and a side question are forks.

### checkpoint

The engine's own marker for a finished turn, which is where a fork can cut.

### helper

A subagent an agent starts on any engine, its own included: a conversation of its own, reached from its row where it was started, which you can read, write to and stop. It tells its agent when it ends, and is listed nowhere on its own.

### side question

A question asked beside a conversation without adding to it: a read-only copy of the conversation that can read files and the web, and closes when you are done.

### lane

The one line a conversation's work waits in: the engine's events, every message and the session's own steps, one at a time, in order. The journal orders its own writes, and your answer to a card writes there directly. What must act at once (Stop, your answer to a card) doesn't wait in the lane.

### check

A schedule that looks for news: every few minutes or hours Matter runs its [Matter script](#matter-script) with no agent at work, and wakes the agent only when the script says so. The person sees its name and what it reads, never a script. See [Schedules](architecture/agent-schedules.md).

### Matter script

JavaScript an agent writes over tools that only read, run by Matter: once in chat (`matter_script`), or again and again as a [check](#check). It is Matter's code mode; OpenCode's and Pi's own are theirs, over their own tools.

### MCP App

A small page another MCP server sends with a tool's answer, drawn in a sandboxed frame in the conversation. A quark's [card](#card) is drawn by Matter's page itself and is not one.

### Matter's agent, a quark's agent, an outside agent

**Matter's agent** is the one you talk to in Matter's own conversation. A **quark's agent** is one a quark runs for its own work. An **outside agent** is any MCP client you run yourself (Claude Code, Codex) and connect to the endpoint. All three get the same tools.
