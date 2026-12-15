# The endpoint

Every agent reaches Matter through one door, the [endpoint](../glossary.md#endpoint): Matter's own agent, the agents [quarks](../glossary.md#quark) run, and any you run yourself ([all three](../glossary.md#matters-agent-a-quarks-agent-an-outside-agent)). The [tools](../glossary.md#tool) share the same [allowed actions](../glossary.md#allowed-action) and [requests](../glossary.md#request), with helpers, schedules, shown pages, told task results and `tell` requiring a conversation in Matter.

```mermaid
flowchart TB
    MA["Matter's agent"]
    QA["A quark's agent"]
    OA["An outside agent"]
    R["matter mcp"]
    subgraph main["Matter, in main"]
        E["The endpoint, /mcp"]
        MT["Matter's own tools"]
    end
    QT["Every quark's tools"]
    MA -->|"its own token"| E
    QA -->|"a token per agent"| E
    OA -->|"stdio"| R
    R -->|"the home's token<br/>and a session"| E
    E --> MT
    E --> QT
```

Who calls is known from what the request carries: a token Matter issued, and for an outside agent the [session](../glossary.md#session) Matter gave its client. Nothing an agent says about itself counts. The rest of a call's way is [A call's path](calls.md).

## Rules

- **The outside command `<home>/bin/matter mcp` is frozen.** Clients store it in their own configuration, so its path, subcommand and stdio relay contract stay stable across releases.
- **This computer only.** The endpoint listens on 127.0.0.1 and answers 403 to a request whose `Host` isn't its own address, that carries a non-empty `Origin`, or whose token Matter didn't issue (`EndpointAccess`, `src/quark-host/endpoint-access.ts`). Another computer's agents never reach it: that computer's Matter asks this one's door, as the device it is paired as, and the door runs one call of one tool of a fixed set through the same tool runner (`POST /computer/tool`, `ComputerAgents`, [helpers on another computer](agent-subagents.md#helpers-another-computer-starts)).
- **Each outside client is an agent of its own.** Its `initialize` gets a session, and a request without a known one runs nothing (`startSession`, `EndpointAccess`).
- **No Matter tool returns secrets, credentials, settings (but the look `matter_appearance` reads) or allowed actions' states, answers approvals, confirmations or forms, or clicks or types in a window.** `matter_secret_request` only asks the person (`src/server/agent-secrets.ts`).
- **Seeing windows is an allowed action.** `matter_screenshot`, `matter_record` and `matter_window_read` need "Let agents see Matter's windows", an allowed action that starts on, checked before and after each step (`src/server/window-handlers.ts`), and for a recording all the while it records (`src/server/window-recording.ts`).
- **Changing the look is an allowed action.** A change by `matter_appearance` needs "Change Matter's look", which starts on, checked in the appearance file's write order, so one turned off before the change's turn holds (`src/server/agent-appearance.ts`). It asks no card: it applies at once, and every page that paints this computer's look shows "Look changed" with Undo, which saves the look from before that change (`matter.appearance.onAgentChange`, `agentLooksAtom`). The read works with it off.
- **A window request lives in the page it was sent to** (`Windows`, `src/server/window-handlers.ts`), and ends as [How it fails](#how-it-fails) says.
- **A task answers the agent that started it.** `matter_task` and `matter_task_cancel` find a task only for that agent; to any other its ID names no task, in the words a missing one has (`known`, `Tasks`, `src/quark-host/tasks.ts`).
- **Agents outside Matter count as one caller for tasks:** every one of them holds the same token, which is the person's, and a client that reconnects is a new session that must still reach the task it started. The cost is that one outside agent can read or cancel another's task.
- **An outside call that waits on the person ends with its session.** A call that waits on a card of the person's (Matter's card turning an allowed action on, or a confirmation) is a task at once. When the outside session that made it ends, its card goes, nothing is written or run, and `matter_task` reads `TASK_CANCELLED` (`outsideEnded`, `src/quark-host/endpoint.ts`; `cancelWaiting`, `src/quark-host/tasks.ts`). A session ends when its client leaves (`DELETE /mcp`, which `matter mcp` sends as its stdin ends) or when Matter forgets it, so an outside client stays connected while the person decides.
- **Marketplace and install tools fetch Git sources, Matter's site and uncached npm packages** (`src/installer/build.ts`).
- **A page an agent shows loads nothing but itself** (`src/shell/pages.ts`).

### Who each request is

| Agent | What it carries | Where that lives |
| --- | --- | --- |
| An outside agent | The home's token, `<home>/mcp-token` (0600), and its session | The token on disk for the relay. The session in memory. |
| Matter's agent | Its own token, made at each start | Memory, its start message, its engine's environment |
| A quark's agent | A token per installation and key (`EndpointAccess.issue`) | Dropped as its [installation](../glossary.md#installation) stops (`EndpointAccess.revoke`) |

### What an agent is sent

| What | Its bound |
| --- | --- |
| Matter's instructions, at connect (`MATTER_INSTRUCTIONS`, `src/sdk/matter-instructions.ts`) | At most 640 bytes (`tests/mcp-budget.test.ts`), only what changes an agent's first move |
| Each of Matter's tools' descriptions | At most two sentences and 240 bytes (`tests/matter-tools.test.ts`), with what an input means in its field's description |
| `matter_quark_guide` | Its index, without a topic |
| `matter_log` | Only what grows by a natural unit pages: its newest lines, and `before` the older ones, a line too long to send cut with its length said |
| Any of Matter's tools' answers, a declared failure too | The bound a quark's tool has: 64 KB to an agent and 4 MB in all, or `RESULT_TOO_LARGE` (`boundedResult`, `src/quark-host/answer-size.ts`). Image, audio and an embedded file's bytes count only toward the 4 MB |
| A quark's skills | Claude, Codex and Pi load them natively, and OpenCode does when it can merge them into the configuration it inherits; otherwise it reads them with `matter_skill`. An outside agent lists and reads them with `matter_skill`, each with when to use it. Any agent can read one with `matter_skill` |

## Why it is shaped this way

- **One endpoint for every agent.** Cost: every tool must make sense to an agent with no conversation in Matter, and `matter_html_render` refuses one ([decision](../decisions.md#outside-agents-get-what-matters-agent-gets)).
- **A session per outside client.** Cost: a relay from before sessions is told to restart (`MATTER_UPDATED`) ([decision](../decisions.md#each-outside-client-that-connects-is-an-agent-of-its-own-by-a-session-matter-gives-it)).
- **A secret an agent asks for never passes through the agent.** Cost: an outside agent's secret is typed on Matter's waiting card ([decision](../decisions.md#a-secret-an-agent-asks-for-goes-from-matters-card-to-its-store-alone)).
- **What connecting costs is held to a budget**, by `tests/mcp-budget.test.ts`: the tools listed, the instructions and the guide's index ([decision](../decisions.md#what-matters-tools-cost-an-agent-is-kept-small-without-a-router)).

## How it fails

| What goes wrong | What the agent sees | What Matter does |
| --- | --- | --- |
| Matter isn't running | The relay: "Matter isn't running on `<home>`. Open Matter, then try again." | Nothing runs. |
| Matter is starting and its routes aren't attached yet | `MATTER_STARTING` for a tool call, 503 for anything else | Nothing of it ran. |
| Matter is quitting and its routes have closed | `MATTER_QUITTING` for a tool call, 503 for anything else | Nothing of it ran. |
| The quarks are starting again | `QUARKS_STARTING` from a quark's tool | Matter's own tools keep answering. |
| Matter couldn't start its quarks at all | `QUARKS_FAILED` from a quark's tool, with the reason | Matter's own tools keep answering. **Restart quarks**, in Matter's menu, starts them again. |
| 16 requests are already open | `MATTER_BUSY` for a tool call, 503 for anything else | Nothing of it ran. |
| An engine Matter runs stops reaching the endpoint, as Claude Code marking its `matter` server failed | Matter's tools gone from its list, then one line from Matter before its next prompt | Connects the engine again where it can, and shows the conversation's line with **Reconnect** where it can't ([Engines and drivers](agent-engines.md#how-it-fails)). |
| Matter started again and forgot the session | Nothing | Answers 404 before anything runs. The relay connects again and sends that message once more. A call cut off by Matter ending is answered with an error and never sent again. |
| An agent names another agent's task | `UNKNOWN_TASK`, as for one Matter never had | Nothing is read or stopped. |
| A session calls a tool it still lists whose quark is gone or off | `UNKNOWN_OPERATION` ("No running quark offers that action.", with where to look), or `QUARK_NOT_RUNNING` ("<Quark> is turned off.", with how to turn it on) | Nothing ran; its stream has told it the list moved. |
| The person turned seeing windows off | `SCREENSHOT_DISABLED` | No pixels or words leave. |
| A window request gets no answer within 10 s on Matter's clock | `MATTER_NOT_VISIBLE` | |
| The page a window request was sent to goes | `MATTER_WINDOW_GONE`, at once | |
| There is no page to send a window request to | `MATTER_WINDOW_NOT_OPEN` | |
| Main can't read a window request's answer | `MATTER_WINDOW_UNREADABLE` | |

## Reference

<details>
<summary><b>Who each request is: tokens and sessions</b></summary>

A call carries its caller as `Caller` (`src/quark-host/callers.ts`). A quark hears it as `ToolCaller`: its own agents by key, other agents by an address, an outside agent by its session (`toolCallerFor`).

A quark's agent's token names its key. Which life of the key calls is read once, as the call arrives (`OwnAgents.describe`), and the caller carries that record, so the call's task, cards, page and schedule belong to that life. A quark the call reaches hears that life named and no other: if the key's record has changed by then, the call ends with `AGENT_GONE` (`describeLife`).

A token is checked again once a request's body has arrived, so one revoked meanwhile opens nothing.

Outside sessions (`EndpointAccess`):

- `initialize` is answered with a key in `Mcp-Session-Id`, and calls are stamped with the session's public ID and the client's `clientInfo.name`, cut to 60 characters.
- Matter keeps 256 (`SESSIONS_AT_MOST`), forgetting the one used longest ago, and none across a restart.
- A request with no session is answered `MATTER_UPDATED`, as a tool's failure or a JSON-RPC error (`answerSessionless`, `src/quark-host/endpoint.ts`).
- `DELETE /mcp` with the key ends one.
- A client of one of Matter's own agents gets an `Mcp-Session-Id` too, kept nowhere: it only tells two clients of one agent apart, in the key of each running call.

</details>

<details>
<summary><b>A session's stream</b></summary>

What Matter tells a session unasked travels on the one stream MCP's HTTP transport gives it: `GET /mcp` with `Accept: text/event-stream` and the session's `Mcp-Session-Id` (`makeToolStreams`, `src/quark-host/endpoint-streams.ts`). It carries only `notifications/tools/list_changed`, from one comparison of the host's state that every stream shares (`listMoves`), so a session hears when the host's tool set moves.

- **One a session, by its token and session key:** a second ends the first. 256 at most, the oldest ending first; a client opens it again when it next connects.
- **It takes none of the 16 requests that run at once:** it runs nothing.
- **An outside client's needs the session Matter knows,** or it answers 404 and the client connects again; without `Accept: text/event-stream`, 406.
- **It ends with its client, its session's end (`DELETE /mcp`, or Matter forgetting it) and the routes' close as Matter quits.** A quark agent's token revoked ends it before it tells anything more, and so does a client that stopped reading, rather than Matter holding what it doesn't read.

</details>

<details>
<summary><b>The relay: matter mcp</b></summary>

A client adds Matter as a command, `<home>/bin/matter mcp` (`relay`, `src/sdk/build/mcp-bridge.ts`), never as an address. Settings → Agent shows it for Claude Code, Codex and any MCP client (`connectCommands`, `src/server/outside-agents.ts`). Plain `<home>/bin/matter`, with no arguments, opens Matter on that home and returns at once, detached from the terminal and holding none of its caller's input or output (`docs/architecture/kit.md`, Preparing the kit at startup).

- Unless it is given `MATTER_MCP_URL` and `MATTER_MCP_TOKEN` (both, as Matter gives its own agents), it reads `mcp.json` and `<home>/mcp-token` for every message, so it reaches a Matter started again on another port or with a new token.
- On a 404 it connects again as its client first did and sends the message once more, since none of it ran.
- With each session it gets, before its client hears it is connected, it opens that session's stream and writes each message Matter sends on it to its client as a line, so a stdio client hears `tools/list_changed` too. A stream that ends stays closed until the relay's next session. When it connects again for a Matter that forgot its session, it tells its client to list again, since that Matter may run other tools.
- When its client leaves (stdin ending, or SIGINT, SIGTERM or SIGHUP), it spends at most a second (`ENDING_MS`) ending its session, then exits. A Matter that doesn't answer within that second keeps the session, as does a relay killed outright, until Matter forgets it or quits.

</details>

<details>
<summary><b>What every agent gets</b></summary>

- A listing omits quark routing metadata (`matter/permission`, `matter/timeoutMs`, `matter/card`) and default task support. Cards keep `ui.resourceUri` and tools that ask keep `matter/asksThePerson`. Listed schemas omit safe-integer maxima and UUID patterns, and read-only annotations omit `destructiveHint`; call validation still uses the original schemas.
- The tools of each quark that runs or is on its way, and Matter's own (`sessionQuarks`). A tool declared `ownAgents: true` is visible and callable (including `matter_quark_operations`, `matter_quark_call`, its describer, and any card resource used only by hidden tools) only to agents that quark opened and their helpers; every other caller gets `UNKNOWN_OPERATION` (or an unknown card resource). The server declares `tools.listChanged`: when what a session would list moves (a quark installed, removed, turned off or on, failed, or updated with another name, description or schema), its stream hears `notifications/tools/list_changed` and its client lists them again (`listMoves`, `src/quark-host/quark-tools.ts`). A quark started again on the same tools, as `matter-quark dev` does on each save, moves nothing, so no client lists again and loses its prompt cache. What each of Matter's engines does with it is [Engines and drivers](agent-engines.md#rules). A client that keeps the tools it listed reaches a later quark by `matter_quark_call`, with the operation's name apart from its quark (`wait_for` of `matter_<id>_wait_for`): the one name an agent has for it. The name in the quark's code (`waitFor`) is the author's, and `matter_quark_call` refuses it with the name to use (`AgentTools.operation`, `src/quark-host/agent-tools.ts`).
- A listing requested with `x-matter-tool-identity: 1` carries each tool's exact endpoint name as `x-matter-tool` in its parameter schema (`TOOL_NAME_HEADER`, `TOOL_NAME_META`). Pi's private MCP registration sends this header on each request; other listings keep their ordinary bytes. It requests a representation, grants no access and adds no argument. Pi preserves the annotation when it renames tools, so Matter's gate can report the original identity. `matter_quark_operations` follows the same request header.
- A request with `x-matter-tools-follow: 1` says its engine lists Matter's tools again once they move, as each engine Matter ships sends it (`TOOLS_FOLLOW_HEADER`, `src/sdk/tool-names.ts`). It only chooses the sentence either install tool's answer gives a quark that runs (`reach`): its tools are the agent's own from its next turn, or, without the header, call them with `matter_quark_call` until its tools list them. It grants nothing.
- Each running quark's [cards](../glossary.md#card) as MCP Apps (`io.modelcontextprotocol/ui`), at `ui://matter/<id>/<view>`, the document its build made.
- Matter's agent and quarks' agents hear their finished tasks unasked, as Matter's messages (`taskReport`), except a task they cancelled themselves or one Matter's quitting ended. An outside agent asks `matter_task`.
- A quark tells Matter's agent, or the agent behind one of its calls, something with `Agents.tell` (`src/sdk/backend/services.ts`). An outside agent can't be told.

</details>

<details>
<summary><b>Matter's own tools</b></summary>

`src/quark-host/matter-tools.ts` and a file per group in `src/quark-host/matter-tools/`, named in `MATTER_TOOLS` (`src/sdk/matter-names.ts`). Each tool's entry declares the failures its Effect can fail with (`matterTool`): one it doesn't list doesn't compile. What a tool asks of main goes through the `MainRequests` port (`src/quark-host/ports.ts`), answered within its bound of main's own work on the tools' deadline wheel, paused while the person decides (`boundedAsk`, `matter-tools/main-requests.ts`). Their descriptions are where agents learn them; their bounds are [What an agent is sent](#what-an-agent-is-sent). "Asks" means the call waits for the person on a card, as a [task](../glossary.md#task).

| Tools | What they do | Guarded by |
| --- | --- | --- |
| `matter_windows`, `matter_window_open`, `matter_window_close` | List, open and close windows; an open with `on` opens that computer's quark in this page | |
| `matter_screenshot`, `matter_record`, `matter_window_read` | A window as a PNG or a video, or its parts as lines | "Let agents see Matter's windows" |
| `matter_quark_guide`, `matter_skill` | The guide to building quarks, a quark's skill | |
| `matter_quarks`, `matter_log` | Installed quarks (compact list by default, or `{ quark }` for full detail and live paths), why one doesn't run, failed installs, Matter's kit while it isn't ready (`kit`: preparing, or failed with its problem) and the workshop's problem when there is one, logs | |
| `matter_quark_install` | Installs a Git commit (`url`, `ref?`, `path?`, `replace?`) | Asks |
| `matter_quark_install_folder` | Builds and installs a local folder (`folder`, `replace?`, `upstream?`) | Asks when replacing another source or taking up a removed quark's data |
| `matter_quark_remove` | Removes the quark confirmed, keeping its data | Asks |
| `matter_quark_switch` | Turns a quark on or off (`on`): exactly the installation and package its card showed, or `QUARK_CHANGED` | Asks, each way; the card says when the asking agent is the quark's own |
| `matter_quark_restart` | Starts a quark that failed again, as **Start again** does, answering how it stands then (`status`, `problem`); any other is `QUARK_NOT_FAILED`, and one that just failed again waits (`QUARK_RESTART_TOO_SOON`) | |
| `matter_quark_source`, `matter_quark_upstream` | A quark's exact source, or its original's update, in a folder | |
| `matter_quark_operations`, `matter_quark_call` | A quark's operations, listed or one read, and called, by what follows the quark's prefix in each tool's name; with `on`, and `matter_quarks` too, on another computer, a call that goes on there a task here ([Helpers on another computer](agent-subagents.md)) | The quark's own checks; there, that computer's |
| `matter_marketplaces`, `matter_marketplace_add`, `matter_marketplace_remove` | [Marketplaces](../glossary.md#marketplace) and their quarks | Adding and removing ask |
| `matter_task`, `matter_task_cancel` | Read or cancel one of the agent's own tasks by its ID | |
| `matter_gluons` | Finds [gluons](../glossary.md#gluon) | |
| `matter_secret_request` | One of a quark's declared secrets | Asks |
| `matter_schedules`, `matter_schedule_set`, `matter_schedule_remove`, `matter_schedule_run` | This conversation's schedules: listed, added or changed (`id`; off pauses), removed, or run now | All four need a conversation in Matter (`SCHEDULE_NO_CONVERSATION`). Setting and removing ask; running now doesn't. |
| `matter_html_preview`, `matter_html_render` | Preview a page, or show it | Render needs a conversation in Matter |
| `matter_subagent_*` | [Start, message, stop, answer, read or wait for a helper](agent-subagents.md) | Only the caller's own helpers; needs a conversation in Matter |
| `matter_engines` | The engines the person has, each one's state, models and options, and which can be a [subagent](agent-subagents.md); every list cut and paged, a cut answer saying once how to see the rest (`rest`) | Without an engine, starts none; naming one reads it where Matter holds none, else checks its sign-in at most once a minute |
| `matter_appearance` | This computer's look as Settings → Appearance shows it: the background (`{ quark, name }`, null for none), the theme shown, its mode and the glass's preset (`custom` while set by its sliders), and, with nothing given, what is offered here (`choices`: the enabled quarks' backgrounds, every theme with its mode, dark and light, the glass presets); given any of `background`, `theme`, `mode`, `glass`, it changes them at once, as the page's own menus do (a mode takes that mode's last theme, as **Dark or light** does; the mode already shown keeps its theme), answers the look then and what became of it (`next`), and nothing changed tells no page. A background or theme not offered here is `UNKNOWN_BACKGROUND` or `UNKNOWN_THEME`, its words naming what is; a theme with another mode is `THEME_MODE_MISMATCH`; a look that couldn't be read is `LOOK_UNREADABLE`, written over by nothing but the person's own choice; any refusal changes nothing. Each computer has its own look: with `on`, that computer's is read or changed, under its own switch, whose refusal there names that computer (`appearanceThere`), and that computer's window shows the change and its Undo | "Change Matter's look", for a change (`LOOK_CHANGE_OFF` says where to turn it on) |
| `matter_computers`, `matter_computer_add`, `matter_computer_rename`, `matter_computer_remove`, `matter_computer_update` | Settings → Connections for the agent (`src/server/agent-computers.ts`): this computer's name (`here`) and icon (`icon`), where its own Matter update stands in Settings → About's words (`updates`, `updateSentences`: the version running, one ready and what the person does to take it, the row's line), a read in every mode, which checks nothing; each computer added here by name with its icon once it said one, its address's host, the version and system it said (`version`, `system`), and where it stands now (`state`, the page's row's words, what to check after them: Connected, Not reachable, Needs an update with which side is older and what a press would meet, that it no longer lets this one in, or that the person turned it off here, which is asked nothing), each asked who it is once, all at once, within the ten seconds a ticket gives it (`Computers.standings`), and the name it says kept, as its row shows it; a tool's `on` by a name asks the one computer of that name here whether it still goes by it, failing as it does where it doesn't say, and where it says another, or none here has it, asks them all, by the names they say now (kept here or not), so one renamed there is found by the name on screen and never by the one it left; an ID is taken as it is; the page's own Add a computer shown in Matter's window for the agent's ask, by its ID (`matter.computers.onAddAsked`), answered once with the computer the person added in the sheet shown for that ask, by name, or why none was (`added: false`, `why`: closed; one fixed sentence per refusal the sheet showed, with no name, host or address; a computer added already whose kept session still lets this one in, by name, connected as it was; the person adding one already; the window gone), nothing of the link, code or session (`Computers.askAdd`); this computer renamed as Rename does, its icon changed with it or alone (`icon`, one of `COMPUTER_ICONS`; neither given is `COMPUTER_UNCHANGED`), answering the name and icon kept; a computer removed by the name the read gave, answered with what that computer said of its pairing with this one (`there`: `unpaired`, `already`, `unconfirmed` when that computer didn't confirm, `notAsked` while off here), its time covering its subagents' stop, the unpair there and the home's write (`REMOVE_WITHIN_MS`); and one on an older release updated by its name, answered `restarting` with the release it restarts into. `next` names what acts | Adding takes no link, address or host: the person adds a computer found on their Tailscale network, or pastes its link, in the sheet, and the other computer's card is the gate, so no card of Matter's comes first. While the sheet shows, no window tool sees Matter's windows (`PAIRING_LINK_SHOWN`). Only the sheet shown for an ask settles it: the person's own sheet takes an ask while nothing is typed in it, else the ask ends with the person adding one already. A call cancelled retires its ask, and the sheet closes while nothing is typed in it; one typed in stays the person's. No Matter window, or one still on its first-open screens, is `MATTER_WINDOW_CLOSED`. Renaming asks nothing, as the person's own doesn't. Removing asks with the page's own words ("Remove studio?") and removes only the ID its card named: one removed meanwhile is `COMPUTERS_CHANGED`; a name no computer has is `COMPUTER_NOT_NAMED`, one two have `COMPUTER_NAMED_TWICE`, and neither asks. Updating asks with the row's words, the agents working there read just before ("studio restarts into Matter 2026.11.21.01, and what runs there stops. 3 agents are working on it now."), and carries the two releases its card read: one that changed meanwhile, or was removed, is `COMPUTER_UPDATE_CHANGED`; one a press can't update is `COMPUTER_NOT_UPDATABLE` in the row's words, and asks nothing; that computer's refusal is `COMPUTER_UPDATE_REFUSED` in the row's words; no answer by its five minutes is `COMPUTER_UPDATE_UNANSWERED`, and `matter_computers` shows where it stands |
| `matter_remote_access_pair` | Asks the person to pair a device: a link made for Matter's window, shown there with the code alone, and answered once with the device the person let in on its card, by name, or why none did (`paired: false`, `why`); nothing of the link ([Trust](trust.md)) | No card of Matter's before the sheet: the device's card is the gate (an engine in a mode that asks before each tool still asks for this one first). A call cancelled ends its link and its sheet. Remote access off (`REMOTE_ACCESS_OFF`), not ready or Funnel on (`REMOTE_ACCESS_NOT_READY`), or no Matter window (`MATTER_WINDOW_CLOSED`) shows nothing |
| `matter_remote_access`, `matter_remote_access_set` | Whether the person's devices reach Matter through Tailscale, as Settings → Connections reads it, with what acts next (`next`): a step left (its code, the page's sentence, and what only the person can do, with no sign-in link and no password through the agent, `stepGuidance`, `src/contract/devices-reach.ts`), Funnel on for Matter's address (neither on nor off: its words and the command that turns Funnel off, for the person to run, `funnelGuidance`), off (with Tailscale's refusal and its command when it refused the forward as Matter started), or on at its address, where a new device still needs the person's yes on Matter's card; the read also lists the devices paired (`devices`: each by name, with the computer's day it last opened Matter or paired, `lastUsed`, and `connected` while a page of it is open; no ID), or why they can't be read (`unreadable`); and Serve's forward turned on or off (`on`), answered as the reach alone, or `TAILSCALE_REFUSED` with the command (`src/server/agent-remote-access.ts`) | Setting asks, each time and each way; a step left, Funnel on, or a forward already as asked asks nothing. A turn goes through `Devices.serve`, so the switch's choice is kept (`forward` in `door.json`) and every page hears it (`matter.devices.onTurned`). Neither runs a command of a step: one that needs the person's password or sign-in is the person's to run in a terminal, and the rest the agent's, with its own tools. A Tailscale that changed while the card waited is turned nowhere (`REMOTE_ACCESS_CHANGED`). Renaming a device and unpairing one or all stay the person's, in Settings → Connections |

</details>

<details>
<summary><b>Windows</b></summary>

The window tools go to the trusted main frame, which applies the change and answers once it has rendered (`src/renderer/use-window-requests.ts`). Matter's menu, a view's `open`, a notification and an agent take one plan to open a window (`planOpen`, `src/renderer/window-requests.ts`), so each brings forward the same one. A notification, a place picked in the palette, and Open on a call's card or a held item go first to a window of the quark that already shows exactly that place; only where none shows it does the quark's window the person was in last go there, rather than another opening beside it (`planReusing`). `placementsFor` (`src/renderer/window-layout.ts`) lists the placements, which each layout reads its own way. A window change hands the keyboard back to a field the person is typing in.

`mini` is the same in every layout: the one small window, out of the layout, floating above every other window in the area's corner until the person moves it (`WindowArea.mini`, `minied`, `src/renderer/window-area.ts`). Another window made small gives it back, as any other placement or its close does. A page its view draws moves into it and back without loading again ([web surfaces](web-surfaces.md)). Why a placement: [decision](../decisions.md#a-mini-player-is-a-placement-the-one-small-window-above-the-others).

An agent reads a window's values with the quark's tools and the params `matter_windows` reports, never from a screenshot. A window on another computer names that computer (`computer`, `AgentWindow`, absent for this computer's own), whether the page holds its connection or not: a quark's window by the computer it was opened on, Matter's conversation by the one it shows, Settings by the one it draws (`settingsComputerAtom`). Its things live there, and this computer's tools of its quark don't reach them, so the tool's words have an agent pass a window's params to its quark's tools only where it names no computer. A screenshot shows whatever is on screen, Settings included. It is refused while Matter is hidden or minimized, capped at 2,000 pixels a side (`SCREENSHOT_MAX_SIDE`), and the window flashes after it. A window read never gives a password's value (`src/sdk/window-outline.ts`). Only trusted IPC turns the allowed action on or off (`matter.windows.setSeeWindows`).

A recording (`matter_record`) is of one window at a time across Matter. Its start needs the allowed action, no pairing sheet open and Matter on screen, and brings the window to the front; while it records, the window has a steady outline in the accent colour and says Recording in its title row, with Stop, all inside the video. The shell records Matter's own page with the recorder web pages use (`src/shell/recorder.ts`), cropped to the window's rectangle as the page follows it (`area`, which the page answers once the window has moved), into a video whose size the window's first size sets, within 1,920 by 1,080 pixels, the window drawn whole on black when it is resized (`src/shell/window-recording.ts`). Web pages in Browser's windows and a device's live screen are in it, as they are in a screenshot: both are drawn in Matter's page. The crop moves when the page says the window moved, which reaches the recorder before the captured picture does: for about a tenth of a second after each move or resize, the video shows that rectangle as it was before (measured 90 to 130 ms from a change in the page to its capture, on Linux). It ends at the agent's stop, the person's Stop, the window minimized, behind another window's tab or closed, or web recording's bounds (60 seconds, 50 MB), each keeping what was captured; the allowed action turned off or a pairing sheet shown ends it and deletes the file, checked once more as the recorder ends (`src/server/window-recording.ts`). A start's mark, the recorder's start and the watch on it are one step a cancel waits for; a start cancelled meanwhile ends what it began and deletes it. The agent's stop answers the file's path, length and size, and what ended it first if anything did. The file is WebM in the home's `window-recordings/`, named for when it was made; the newest 20 are kept (`src/home/window-recordings.ts`).

</details>

<details>
<summary><b>Installing and removing quarks</b></summary>

- **A folder** installs without asking, unless it replaces a quark from another source or takes up the data a removed one left. Both need `replace` (`src/server/install-questions.ts`). A folder that replaces a quark is copied before the person is asked, and accepting builds that copy over exactly the installation shown. One asked about only for the data a removed quark left is not copied before the question: after the yes, its build copies the folder as it is then, so a change made to that folder while the install waits goes in.
- **A Git source** installs once the person accepts its review (`src/server/agent-installs.ts`). Meanwhile the task names the review copy's folder (`toRead`, `src/quark-host/person-turns.ts`).
- **A replace keeps the installation.** `replacing` turns its allowed actions off on disk before the registry records the new package, so a failed write installs nothing; one the person kept off (`false`) stays so. The person's own version of the same quark, a folder replacing the Git quark it records as its `upstream` (`ownVersion`, `src/home/registry.ts`), keeps every decision for an action its new package still declares under the same title (one renamed starts off, as a new one); of those on, only the ones its card named as staying on, by title, stay on, and one turned on while the card waited goes. An action it adds starts undecided. Every replacement's answer says what stayed on, or that all went off.
- **Builds** take turns as [Quark updates](quark-updates.md) says (`buildKeys`, `src/installer/build-queue.ts`), outside any change of quarks. The install is then stored as one change. A changed package, or a failed quark's same one, starts the quark again, with the quarks that use what changed. A package built the same as the running one changes nothing and starts nothing; built from another source, only where it is installed from changes, and the install's answer says so. Turning a quark off or removing one never waits on a build.
- **Who started it** (`QuarkBuilding.by`) decides where it shows: the person's in Settings → Quarks or the Marketplace, an agent's or a rebuild's beside the mark: one line in the title row while it only reports, a card under the mark once one failed (`InstallCard`).
- **A failed install is kept** (`failed`) until the quark builds again. `matter_quarks` lists them with their reports (`failedInstalls`), so **Ask Matter to fix it** reaches an agent who can read why. Dismiss hides one, on the card or in Settings → Quarks alike, while Matter's window runs (`dismissedInstallsAtom`, `src/renderer/shell/facts.ts`); `matter_quarks` still lists it. The person's next attempt that fails shows again, though it fails word for word as before and keeps that failure's ID. What a quark's UI throws as Matter draws it goes to its log (`matter.quarkLogs.write`).
- **Removing** takes exactly the entry confirmed, refuses one that changed since, and keeps its data. Marketplaces go through the window's own modules (`src/server/agent-marketplaces.ts`).

</details>

<details>
<summary><b>Secrets</b></summary>

`matter_secret_request` asks for a quark's declared key, or one under a declared prefix, on Matter's own card with the quark as requester. The asking agent's conversation draws it, its field hidden until the person shows it. The value goes over trusted IPC to the installation's store.

The request is bound to `{ id, installation, revision, key }`. Before the host takes a change of quarks, the requests bound to a quark it replaces or removes stop and their writes settle, and none binds to such a quark until the host runs the new set (`across`, `src/server/agent-secrets.ts`). Main checks the binding again as it saves, and only the revision the person answered for hears the key. Its backend hears the key on the `changes` of `Secrets` (`(yield* Secrets).changes`, `src/sdk/backend/services.ts`) and reads it with `Secrets.get`.

</details>

<details id="tasks">
<summary><b>Tasks</b></summary>

When and why a call becomes one is [A call's path](calls.md). Its life (`Tasks`, `src/quark-host/tasks.ts`):

```mermaid
stateDiagram-v2
    [*] --> running: longer deadline, past 30 s
    [*] --> waiting: asks the person
    running --> waiting: asks the person
    waiting --> running: answered, or card closes
    running --> done: answers
    running --> failed: fails, or its quark stops
    running --> declined: fails after a no
    running --> cancelled: matter_task_cancel
    waiting --> cancelled: matter_task_cancel
    running --> interrupted: Matter quits
    waiting --> interrupted: Matter quits
```

- A call becomes one by asking only once its request waits for the person, never for one refused at once. When the request settles, answered or closed unanswered, the task runs on.
- The call runs as one fiber in `Tasks`' scope from its start to its end; becoming a task only stops the request waiting for it. Before it is a task, its request ending or being cancelled interrupts it. After, `matter_task_cancel` does. A call whose work goes on on another computer gives its task its stop there from the moment it is asked there (`StopThere`), settled however it ends: the task's end records how it went, and the cancel answers once that is recorded, bounded by the stop, with `left` in the call's words where it wasn't confirmed there, as every read of the task says it ([Subagents](agent-subagents.md)).
- A client cancels with a request of its own (`notifications/cancelled`). The endpoint keeps each running call by who made it (token and session) and its request's ID, and that request ends the call it names (`calls`, `src/quark-host/endpoint.ts`). A cancellation starts nothing, so a request past the cap is still read for one: a busy Matter still stops a call.
- A finished task's report goes to the life of the agent that started it. An agent made again under the key isn't told (`taskReport` with the caller's record, `src/server/agent-layers.ts`).
- Live tasks an agent started (`Tasks.working`) feed that conversation's `background` state in the agent process (`tasks-working`), so its standing reads **Waiting** and it stays unsettled until every task it started ends, is cancelled or its quark stops. Nothing is stored: after a restart of Matter, no task exists.
- Tasks live in main beside the endpoint and outlive the quarks starting again. Quitting closes `Tasks`' scope: each running task is recorded `interrupted`, told to no one (`matter_task` answers `TASK_INTERRUPTED`), its call interrupted, and a call asked after answers `MATTER_QUITTING`, as does one that wasn't a task yet.
- A task whose quark's process ends under it ends `failed`, with the call's `QUARK_NOT_RUNNING` (`declined` when the person had said no), and an agent in Matter is told.
- Tasks are kept in memory only. After Matter crashes, the next one knows none of them: `matter_task` answers `UNKNOWN_TASK`.
- A finished task is kept an hour (`KEPT_MS`), 200 at most (`KEPT_AT_MOST`), then `UNKNOWN_TASK`.

</details>

<details>
<summary><b>A page an agent shows</b></summary>

```mermaid
sequenceDiagram
    participant A as An agent in Matter
    participant M as Main
    participant P as The agent process
    participant W as Matter's window
    participant F as The page's frame
    A->>M: matter_html_render
    Note over M: takes the caller's conversation, measures the page
    M->>P: a page record under the turn
    P-->>W: the conversation shows it
    W->>M: matter.pages.show
    M-->>W: a matter-page URL of its own
    W->>F: a webview at that URL
    Note over M,F: main admits it as it attaches
    F-->>W: its height, as it lays out
```

**Why it is held in on every side:** [decision](../decisions.md#a-page-an-agent-shows-is-held-in-on-every-side). Cost: main admits each one, and passes on wheels over it.

The page goes to the conversation whose token called. A quark agent's is taken by its record, so one made again under its key meanwhile is refused (`AGENT_GONE`). A page that draws nothing is refused (`PAGE_EMPTY`). The agent process writes the `page` record under the running [turn](../glossary.md#turn).

- **The session** (`Pages`, `src/shell/pages.ts`, rules in `page-rules.ts`) serves each page at a random `matter-page://<token>/`, in standards mode, with the theme's colours as CSS variables on a transparent ground, and a base sheet (`pageBase`) ahead of the page's own, so a page with no styles reads as the reply: the person's type and corners, which main takes from Appearance (`--matter-font` and `--matter-font-mono` as `fontStack` gives them, the families' faces inline as `data:` sources the policy's `font-src data:` allows, every weight of the text's and the regular of the code's, and `--matter-radius` for the shape), Matter's text colour and size, links in the accent and no margin. Main reads each font file once, from the window's `assets/fonts`, and keeps it (`pageFaces`, `src/shell/page-faces.ts`); a family whose files can't be read falls back along its stack. The default choice adds about 400 KB to a page's document and 23 ms to its load. A check draws in the same sheet, and a change of font or shape serves a page anew. Its policy (`PAGE_POLICY`) loads nothing outside the document and carries `sandbox allow-scripts`. It cancels every other request and grants no permission or download. What no handler sees, such as WebRTC's relays, goes to a proxy at port 0 (`PAGE_PROXY`), and WebRTC stays off UDP (`disable_non_proxied_udp`).
- **Wherever the conversation is**: Matter's window draws a page with its own computer's session, another computer's conversation's too, since the page is the document the window already holds and loads nothing else. A browser on another device draws none.
- **Its life**: a page is served until Matter's page drops it or the server tells the shell that the connection that showed it ended (`WebDesk.gone`, `page-handlers.ts`), as Matter's page reloads or its window closes. The shell holds no connection: the server names the asker by its ID, and the page's height, wheels and keys come back to it as data (`WebDeskSaid`).
- **The frame**: `will-attach-webview` admits only a page served now (`admitPage`), sandboxed, with no preload, Node or popups.
- **In the reply** the page stands alone at the column's width, no bar or border round it. **Its height** is the page's own, plus a pixel, since the size comes rounded and a fraction left to scroll would take every wheel (`frameHeight`, `src/ui/conversation/page-fit.ts`); past 20,000 px (`PAGE_HEIGHT_FIT`) it scrolls inside. Fitting converges whatever the page does (`fitPage`): a report of the frame's own height is the frame talking (`height: 100%`, `min-height: 100vh`) and changes nothing; a page that grows again at once by just what its frame grew (a `vh` box under content) stands at the height the check drew it at and scrolls inside; a height that flips back within a second (`FLIP_MS`) keeps the larger and scrolls. In the reply the frame's `<dialog>` is presentational: the page is a figure named by its title, with its icon the one stop for Tab. While it loads its place keeps the height it was shown at; a failure says so in that place with **Try again**, which serves it anew at the same height.
- **Wheels and keys**: main hears a wheel over a page from the guest's `input-event`, and the conversation leaves its end; and from its `before-input-event`, Escape, which the page hears too, and an opened page closes, and Matter's shortcuts that work in a quark's web page (`web.shortcuts`), which the page doesn't hear: they run where the page's frame is, as from a quark's page (`web.onShortcut`, named by the page's URL). An MCP App's frame gives no such signal.
- **Open full size**, an icon at the page's top end shown on pointing or keyboard focus, lifts the same frame over all of Matter's page: the frame's parent is a `<dialog>` drawn inline until `showModal` puts it in the top layer, out of any transformed or glass window, with everything else dimmed and out of reach. Moving the `<webview>` in the document would load it again, so it never moves, and what the person did in it stays. Its place keeps the reply still. It lays out below the title row, where the system's own buttons take presses (`env(titlebar-area-height)`), and it and all it holds are holes in the row's drag (glass.css). The close is focused on opening and the opener on closing; Escape, in the page or on its controls, the close or a press on the dim closes it. Whatever asks for the person while it is opened puts it back in the reply, and the focus, the keys with it, goes to what arrived: a card a window draws where they answer it, Matter's asks in a conversation (`useAskShown`) or a quark's own card (`useAsking`, from `@matter/ui`, as Terminal's proposal calls it), which say so through `onAskArriving` (`src/ui/asks-arriving.ts`), or something of Matter's drawn over the windows (a card, the palette or a dialog: `[data-matter-overlay]` or `.matter-modal-backdrop` arriving). One already there when it opened doesn't put it back; a toast still draws under it. Putting the page back first takes the focus off its frame, since a commit gives the focus back to what had it as it began; and what arrived holds the keys for a second (`holdKeys`, `KEYS_HELD_MS`): the frame's own focus, which Electron runs in main, may land after it in either order, and each time it takes them back they go to what arrived again, until the person presses or types in Matter's page. Zoom is the `<webview>`'s own (`setZoomFactor`), 50% to 200% in quarters, back to 100% in the reply. A page whose window is put away while opened goes back to the reply.
- **A check** (`matter_html_preview`) draws in a hidden window under the same rules, one at a time, for at most 10 s (`DRAW_MS`).

</details>

<details>
<summary><b>Instructions</b></summary>

`/mcp` sends `MATTER_INSTRUCTIONS` ([What an agent is sent](#what-an-agent-is-sent)) with Matter's own tools.

- **An outside agent's** add who the person is ([The first open](first-open.md)), which Matter's own agents get in their sessions before the next prompt that isn't a command, and again when it changes (`src/agent/engine-session/turn-port.ts`). The quarks' skills aren't sent at connect (every connection would pay for every skill's summary).
- **Codex** puts the instructions before each of Matter's tools it loads.

</details>

<details>
<summary><b>The endpoint's lifetime and port</b></summary>

The endpoint is two services and a layer.

| Owner | What it owns |
| --- | --- |
| `EndpointAccess` (`src/quark-host/endpoint-access.ts`) | In main's layer and needing only the home: the listening socket, its address, Matter's agent's token, the home's token, quark agents' tokens and outside sessions. The agent, the scheduler and a quark's agents reach it and nothing of the host. It listens from Matter's start and answers each request let in "starting" until routes are attached, and "quitting" once they have closed. |
| `endpointLayer` (`src/quark-host/endpoint.ts`) | Attaches the routes for its scope. Main builds them once every owner they ask is made, in a scope that closes before the host's. As Matter quits, the quarks' stop finishes first; then the routes' and `Tasks`' scopes close, ending agents' tasks; the host's scope and the listener close after. |
| `Tasks` | Runs the calls ([Tasks](#tasks), above). |
| `MatterTools` (`src/quark-host/matter-tools.ts`) | Serves Matter's own tools. |

- Each request is a fiber of its own, 16 at once by permits taken without waiting.
- Each MCP handler runs at one edge (`serve`), a fiber of the routes' scope, which its client leaving, the request's own end, a cancellation or the routes' close interrupts, but not a call that has become a task.
- A request is answered within its tool's deadline and 5 s more (`ANSWER_MS`), on the Clock, or its connection ends.
- `Tasks` and `MatterTools` each hold a deadline wheel of their own (`makeDeadlineWheel`, one fiber on the Clock, asleep while nothing is due), ending with its owner's scope: `Tasks`' for a call's 30 s before it becomes a task, `MatterTools`' for the bound of each ask of main.
- A quark's tools are listed by MCP's fields of each operation (`toolDefinition`, `src/quark-host/quark-tools.ts`), with the endpoint's exact-name schema annotation only when requested (`listedTools`). Routing fields such as its permission, deadline and method stay out. The tools that only read, which run without a card, come from the same list (`readTools`).

It serves from before any agent process starts until Matter begins to quit, when its routes answer `MATTER_QUITTING` before the engines stop; Matter's tools answer while the quarks start again. It keeps the port `<home>/mcp.json` names, or takes another and writes it there. A request holds one JSON-RPC message of 1 MiB at most (`MCP_REQUEST_BYTES`). An `mcp.json` that names an address that isn't local stops the endpoint from starting (`MCP_CONFIG_UNREADABLE`): fix it with Matter stopped.

</details>
