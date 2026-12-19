# How Matter works

Matter is a desktop app that runs [quarks](glossary.md#quark): small apps a person asks an agent to build, or installs. A quark owns its data, its windows, its settings and the tools agents use on it. Matter owns everything around them: installing, running and stopping them, drawing them as one app, what agents may do, and what only the person may answer.

```mermaid
flowchart TB
    you["You"]
    page["Matter's page:<br/>its shell and every quark's windows"]
    main["Matter (main)"]
    quarks["Quarks' backends, a process each"]
    agents["Agents, through one endpoint"]
    home["The home, on disk"]
    you --> page
    page <--> main
    main <--> quarks
    main <--> agents
    main --> home
```

Everything goes through the middle. A quark never talks to another quark, to its own window or to an agent except through Matter, which checks each call on the way.

## Start here

Read these eight pages in order.

| | Stop | What you will be able to explain |
| --- | --- | --- |
| 1 | [What runs where](architecture/processes.md) | The processes, and why a quark that crashes takes nothing with it |
| 2 | [A quark's life](architecture/quark-processes.md) | Start, run, fail, stop, and why a changed quark restarts instead of reloading |
| 3 | [What is trusted, and by whom](architecture/trust.md) | Why a quark's backend or an agent can ask the person, and only Matter's own page can answer |
| 4 | [A call's path](architecture/calls.md) | How a button and an agent's tool call reach the same code through one gate |
| 5 | [Live state](architecture/live-state.md) | How a window stays current with its quark's backend |
| 6 | [Agents and engines](architecture/agent.md) | How a message becomes an agent's work, on whichever engine the person chose |
| 7 | [The home](architecture/home.md), then [Matter's updates](architecture/updates.md) | What is kept on disk, and how a newer Matter takes over safely |

Trust comes before calls because a call's checks are trust's words: an [allowed action](glossary.md#allowed-action) and a [request](glossary.md#request). [How a quark is built and tested](architecture/kit.md) is under Every part.

Beside them: [Matter's words](glossary.md) for any term. Code is the reference—each page below holds the mental model, true invariants, failure modes, and pointers to the owning source files.

## Every part

A fact about a part lives on its page and nowhere else. A change to the code changes that page in the same commit.

**Quarks**

| Page | What lives there |
| --- | --- |
| [What runs where](architecture/processes.md) | Matter's processes, what each owns, the page's bridge to main, where each one's code starts |
| [A quark's life](architecture/quark-processes.md) | A quark's process and slot, its phases, commands, PTYs, logs, shutdown |
| [A call's path](architecture/calls.md) | The gate, deadlines, limits, what each failure answers |
| [Live state](architecture/live-state.md) | Watches, frames, the delta engine, stored state's writes |
| [The SDK and the channel](architecture/sdk-and-channel.md) | `@matter/sdk`'s public entries, a member's wire form, the RPC between main and a quark's process, failures crossing it |
| [Quarks that use each other, and gluons](architecture/dependencies-and-gluons.md) | Contract packages, bindings and fit, the gluon hub, how a gluon is drawn and carried |
| [What a built quark holds](architecture/packages.md) | `quark.json`, the built package's layout, carried dependencies |
| [How a quark is built and tested](architecture/kit.md) | The kit, folder builds, packages built again for a new runtime, the workshop, `@matter/testing` |
| [Web surfaces](architecture/web-surfaces.md) | The web pages quarks show: who decides what, and main's ceiling |

**Agents**

| Page | What lives there |
| --- | --- |
| [Agents and engines](architecture/agent.md) | The agent process, a message's path, and the pages below |
| [Engines and drivers](architecture/agent-engines.md) | The engines a person chooses from and where one stands, the driver contract, each engine's driver, engine installation |
| [The conversation and its engine session](architecture/agent-conversation.md) | A conversation's files, the journal, the engine session, modes, switching engines |
| [Turns](architecture/agent-turns.md) | A turn's life, Send now, forks, plans, usage limits |
| [An agent's tools, skills, cards and MCP Apps](architecture/agent-tools.md) | What a session is given, cards, other servers' apps |
| [The person's skills, in Settings](architecture/person-skills.md) | Settings → Skills: the person's skills folder, removing and importing a skill, quarks' skills as agents get them |
| [Sharing skills across computers](architecture/skills-sync.md) | Keeping `~/.agents/skills` the same across paired computers: hybrid clock, tombstones, held-back rules and peer routes |
| [Subagents](architecture/agent-subagents.md) | Subagents on another engine |
| [Schedules](architecture/agent-schedules.md) | Messages a conversation sends itself |
| [How a conversation is drawn](architecture/agent-timeline.md) | From the journal to what a person reads, the message box, Stop |
| [Quarks' agents](architecture/quark-agents.md) | Agents a quark runs: naming, identity, addresses |
| [The endpoint](architecture/endpoint.md) | `/mcp`, tokens and sessions, agents outside Matter, Matter's own tools, tasks, pages agents show |

**The person, the disk and the app**

| Page | What lives there |
| --- | --- |
| [What is trusted, and by whom](architecture/trust.md) | Requests, allowed actions, identity, secrets, the page's policy, the quarks Matter comes with, notices |
| [The home](architecture/home.md) | The home's files and current format |
| [Matter's updates](architecture/updates.md) | The loader and its one eligibility rule, the release keys, versions on disk, checking and downloading, falling back, installers for a new Electron or loader, and what is frozen |
| [Quark updates and marketplaces](architecture/quark-updates.md) | Quark update checks, the site and Git, the files kept for each Git quark, a quark the person changed |
| [The page's state](architecture/shell.md) | The facts main pushes to the page, its requests and saves, compact/multi-computer windows, and what a push draws again |
| [The first open](architecture/first-open.md) | The first open's steps, preferences, what the person said about themselves |
| [The search box](architecture/palette.md) | What a quark lists in the search box, and what main checks |
| [Dictation](architecture/dictation.md) | Writing by voice |
| [Resource lifecycle](architecture/lifecycle.md) | Main as one layer graph: how Matter starts and quits in its order, connections, and owned processes |

The rules a quark is written to are the [quark contract](quark-contract.md).
