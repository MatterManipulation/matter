# An agent's tools, skills, cards and MCP Apps

Quark cards use the quark’s UI inside Matter’s page. Apps from other MCP servers run in isolated frames.

```mermaid
sequenceDiagram
    participant E as The engine
    participant M as Matter (main)
    participant Q as The quark's process
    participant D as The driver
    participant P as Matter's page
    E->>M: calls the quark's tool
    M->>Q: Invoke
    Q-->>M: its structured result
    M-->>E: the answer
    M->>D: what the call shows, under its own ID
    E->>D: reports the call
    D->>P: the card, on the call's record
    Note over P: drawn with the quark's own UI
```

A card reaches the conversation beside the call, never inside the engine's answer. On Claude and Codex the driver joins the two by the engine's own ID for the call. On OpenCode and Pi, which name no call Matter can join, it is a row of its own in the turn.

## Rules

- **The [endpoint](../glossary.md#endpoint)'s token never travels on a command line.** The engine gets it in its environment or its thread's configuration.
- **A card is drawn from the call's record** with the quark's loaded UI (`src/renderer/ViewSlot.tsx`, through `ConversationHost.card`), never from display strings. Its way to the quark's window is an icon at the end of the call's step row (`CardOpener`, through `ConversationHost.cardOpener`), absent in its owner's installed window. The same icon is a call's way to the window it opened, on every page but its computer's own window (`SlotPlace.here`): the person's press opens that quark at that place where they are, and nothing opens without it. The window route carries that window's quark ID and installation through nested card scopes. A held gluon's slot offers no way out of its own: what holds it does.
- **An app is tied to the exact record it came from:** its engine, session and server identity (`DriverSession.mcpApps.serverIdentity`). It is refused, coded, once any of them is another.
- **An app's tool that its server doesn't mark read-only goes under the conversation's [mode](../glossary.md#mode),** as the agent's own calls do (`src/agent/engine-session/apps.ts`). It asks on the approval card, and is refused in Plan. It runs unasked when the conversation works on its own, or once the person chose Always allow for that server.
- **A server's app has one call waiting on a card at a time.** Another meanwhile is refused (`APP_ASKING`), and closing the frame withdraws the card (`APP_CLOSED`).
- **Matter's own server never gets a frame,** whatever its tools declare. Only `mcpApp` (`src/agent/drivers/engine.ts`) makes the app a call carries, and it makes none for Matter's.

## Why it is shaped this way

- **A quark's card is one of its views, drawn in Matter's page,** so selection, focus and theme work across it. Outside Matter the same view is an MCP App. Turned down: drawing quark cards in frames. Cost: a card's look follows Matter's page. ([decision](../decisions.md#a-quarks-card-is-one-of-its-views-drawn-in-matters-page))
- **An app's calls follow the conversation's mode.** No strip asks for a first allow, and a card left by a closed app is withdrawn. Turned down: a per-app allow before any call. Cost: an app runs its server's read-only tools without a first yes. ([decision](../decisions.md#an-mcp-apps-calls-follow-the-conversations-mode))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| The conversation's engine, session or the app's server changed | Opening: the problem beside the app's place, with Try again. A call from an open app: the app gets an error with the problem's message | Refuses to open the document or run the call |
| The app's server is still starting | The frame stays opening | Waits up to 30 s (`untilStarted`), then fails, coded |
| No room left for another document | A coded failure, with Try again | Refuses the opening |
| A quark is updated or removed mid-session | The engine's own copy of its skill may be old | `matter_skill` reads the installed quark's skill at each call. Claude's, Codex's, Pi's and Antigravity's copy is read again as the session starts; OpenCode watches the folders it was given and reads them again as they change. |

Attached gluons and the caller named on a confirmation are resolved in Effect through the same host call. The host derives its caller Effect from the SDK lookup’s result type, leaving that public declaration unchanged.

## Reference

<details>
<summary><b>What a session starts with</b></summary>

```mermaid
flowchart TB
    S["A session starts"]
    E["Matter's endpoint and token"]
    I["Matter's instructions"]
    K["Quarks' skills"]
    S --> E
    S --> I
    S --> K
```

The endpoint serves Matter's tools as one MCP server, the subagent tools among them ([Subagents](agent-subagents.md)). The engine's own tools and the person's own servers sit beside them.

Main gives the agent process Matter's agent's token in its start message, and each quark agent's token in the request that opens it (`get`), never on a command line. A conversation's tools follow its quarks: its engine lists them again when they move ([Engines and drivers](agent-engines.md#rules)), and `matter_quark_operations` and `matter_quark_call` reach one it hasn't listed yet. [The endpoint](endpoint.md) owns the tools.

Matter's instructions (`src/sdk/matter-instructions.ts`) come with the endpoint. A new session hears them as it connects. One taken up again is told them before its next prompt that isn't a command, when they differ from what it was last told (`told` in its session file). A quark's agent is told its quark's instructions the same way.

</details>

<details>
<summary><b>Quarks' skills</b></summary>

Every session but a side question's, a subagent's too, gets the skills of the quarks whose tools it lists (`SessionStart.skills`, `src/agent/drivers/engine.ts`): turned on, built from a package Matter checked, not failed (`sessionSkills`, `src/quark-host/quark-tools.ts`). As it starts, the agent process asks main (`quark-skills`), which answers from the host's state. The agent process never reads the registry.

Each skill is read in the installed package's `skills/` folder. Claude loads the package as a local plugin. Codex's app server adds the folders as extra skill roots (`skills/extraRoots/set`) before its thread starts. Both read the plugin manifest the build writes (`.claude-plugin/plugin.json`, named `matter-<quark>`), so a skill reads `matter-<quark>:<skill>` and two quarks' skills never share a name. OpenCode's server is started with the folders as a configuration layer of its own (`OPENCODE_CONFIG_CONTENT`'s `skills`), added to the person's own skill sources, which it reads and watches, its own subagents' sessions included, since they run in that server. An inline configuration the person gave in that variable is kept whole with the folders added to its `skills`, and one Matter can't read as plain JSON is left exactly as given, that session reading the quarks' skills with `matter_skill`. A folder's braces are written as JSON escapes, so OpenCode's `{env:…}` substitution never expands a path (`skillsLayer`, `src/agent/drivers/opencode-server.ts`); Pi is launched with `--skill` for each folder, beside the skills its discovery finds. Both name a skill by its own `name`, which one of the person's own skills can share. Antigravity is given one more folder, `skills` in its process's temporary folder, holding a copy of each skill under `.agents/skills` that names itself `matter-<quark>:<skill>` (`copySkills`, `src/agent/drivers/antigravity-skills.ts`). It may write in a folder it is given without asking, so it gets copies with no link to a package, and it reads no skill through a link, a `skills.json` or a Claude plugin's manifest (tried with 1.5.16). Its own subagents have the skills too. Generation (`opencode-generate`, `pi-generate`) loads none. An outside agent reads a quark's skill with `matter_skill`.

The build refuses a `plugin.json` inside `skills/` and a qualified name past 129 characters (`QUALIFIED_SKILL_MAX`, `src/sdk/build/quark-build.ts`).

</details>

<details>
<summary><b>Cards, hop by hop</b></summary>

- A quark tool that names a card (`card` on its operation) makes one when it answers with its own structured result. A card whose view says `running` draws from the call's start, and goes (`card: null`) if the call ends with no answer, with the failure's own message (`ended`) when it failed, was declined, cancelled or stopped (`shownOf`, `src/quark-host/cards.ts`).
- Main sends what the call shows, its card and its [gluons](../glossary.md#gluon) (`CallShows`), under an ID of its own, with the tool's quark and name (`UnderCall`, `src/agent/protocol.ts`).
- A window the call opened shows too, once it opened, never after a refused open (`opened`, `OpenedWindow`, `src/sdk/cards.ts`): its quark, a third computer by ID where `on` named one, and the place the window opened at, its params capped as a card's data is. `matter_window_open` sends it under a call of its own, Matter's (`src/quark-host/matter-tools/windows.ts`). A handler's `Windows.open` in an agent's call reaches it through the call (`CallContext.opened`, from `live` in `process-calls.ts`): the process's call ID isn't Matter's ID for the tool call, so the call carries the hook from `callQuarkTool`, which shows its last showing again with the window, and every later showing carries it, so a join that keeps only the latest still has it.
- As the call starts, main asks the conversation which of its turns runs (`turn-now`), and the call's answer waits for that. What the call shows carries that turn (`UnderCall.turn`), so it lands there however late it arrives: main sends each showing on a fiber of its own, and it can come before or after the engine's own reports and answer.
- Claude's and Codex's drivers join it to the engine's call (`UnderCallJoin`, `src/agent/drivers/under-call-join.ts`). The endpoint reads the call the request names (`engineCallOf`): Claude's `claudecode/toolUseId`, Codex's `callId` with its `threadId`. Each driver joins only its own engine's, once the engine reported that call, Codex's in the thread the request named. A call's report is kept past its end and its turn's, 128 at most (`REPORTED`), so a showing that comes late still joins. A Codex request naming a thread the session hasn't reported yet, such as a subagent's before its spawn, waits: only the session's own notifications report a call in a thread of its own or one it saw spawned, so another session's never joins. A Codex that names no call gets the ID in its call's result `_meta` (`matter/card`), read only from Matter's server: where something showed, and always where the call went on as a task, which may show a window it opens later. Whichever comes first waits for the other, 32 at most in each direction (`WAITING`).
- OpenCode's and Pi's drivers have no `underCall`: nothing ties their request to their call. A call no engine named is then a row of its own in the call's turn (`Turns.showAsRow`), one record per ID (`card:<id>`), written again in place as the call shows more, out of the turn's fold; it ends the agent's open words only when that turn still runs. It sits under none of the engine's steps. A call an engine named is that engine's, a subagent's on Claude or Codex included, which joins it: never a row too. Each later showing goes where the first went (`Turns.showAgain`).
- `Turns` writes it on the call's record whenever it comes.
- An answer's pictures its quark attached for the agent alone (`audience: "agent"`, carried as MCP's `annotations.audience: ["assistant"]`) are named to the calling conversation by their SHA-256 (`withhold`, `agentOnlyPictures`, `src/quark-host/call-parts.ts`) before the answer goes, bounded as `turn-now` is, whichever engine runs. Its session remembers the last 32 (`WITHHELD_KEPT`, `src/agent/engine-session.ts`) and keeps no copy of a reported picture with those bytes, so no record names it and nothing draws it. The engine gets the answer unchanged.

| Task’s card | Where its result shows |
| --- | --- |
| Card declares `running` | Stays where it drew, under the call or in its row, and shows its end there. |
| Any card | The task report (`EndedTask`) carries it; the task's line draws it, closed to the view's title, only where the conversation drew none of that call (`ToolCard.call`). |

Quark cards use native UI in Matter.

</details>

<details>
<summary><b>Where an app comes from</b></summary>

A call whose server declares an app for its tool (`_meta.ui.resourceUri`) carries it on its record (`app`), with the call's result as the engine reported it. Claude's and Codex's drivers read their servers' tools as the session starts, and again when a call names a tool it hasn't seen (Claude Code's `mcpServerStatus`, Codex's `mcpServerStatus/list`). Claude reports no structured content of the model's own call, so an app there gets the result's content alone.

Only Claude and Codex draw MCP Apps. A server's identity is a digest of where the engine's configuration declares it, the directory a command runs in and how it is reached, never its environment or headers.

</details>

<details>
<summary><b>The frame and its document</b></summary>

```mermaid
flowchart TB
    subgraph PG["Matter's page"]
        F["The app's frame"]
    end
    M["Matter (main)"]
    A["The agent process"]
    E["The conversation's engine"]
    S["The app's own server"]
    M -->|"its document"| F
    F -->|"calls, by token"| M
    M --> A
    A -->|"same engine and session"| E
    E --> S
```

An app's calls go only through the engine whose call drew it.

The page draws the app in `src/renderer/McpAppFrame.tsx` and answers it in `src/renderer/mcp-app-host.ts`.

- `sandbox="allow-scripts"`, with no origin of Matter's. An app's calls through Matter reach only its own server, but its document may reach the domains it declares (`connectDomains`).
- Documents are capped: 4 MB each (`APP_DOCUMENT_BYTES`, `src/sdk/mcp-apps.ts`) and 32 MB in all (`DOCUMENTS_BYTES`, `src/server/mcp-apps.ts`). A frame opens only its record's document.
- Its document is served by main at `app://mcp-apps/<token>`, with a content policy built from the domains the resource declares (`AppDocuments`, `src/server/mcp-apps.ts`).
- It is as tall as its size messages say, up to 640 px (`TALLEST`).
- Matter's frames load only an open document's address. A frame under an app's document, at any depth, loads only an origin that document declared for frames (`ui.csp.frameDomains`): the server tells the shell those origins before it gives the page the document's address, and the shell answers each navigation from them (`mayLoad`, `src/contract/app-frames.ts`).
- Documents close with their frames. To make room, main drops only pages their frames have loaded.

The document and the app's calls go through the conversation's engine (`DriverSession.mcpApps.readResource`, `callTool`: Claude Code's `readMcpResource` and `mcp_call`, Codex's `mcpServer/resource/read` and `mcpServer/tool/call`). Each is checked against a reading of the engine's servers made for it, and refused when that reading fails.

While its server starts, a document waits. Codex says when each server starts (`mcpServer/startupStatus/updated`). Claude Code's driver asks again after doubling, jittered pauses (`untilStarted`, `src/agent/drivers/mcp-apps.ts`).

</details>

<details>
<summary><b>An app's calls and the approval card</b></summary>

The card asks "Run standin's refresh?", naming the tool by its server's title where the engine passes one on. It offers **Allow** and **Decline**, with **Always allow standin's app** under **…**, through `EngineSession`'s one `permission()`.

- Always allow is kept per server, by engine, name and identity, in `<home>/app-servers.json` (`src/home/app-servers.ts`), changed only over trusted IPC. Main passes it with each of the app's calls after (`unasked`).
- Settings → Allowed actions lists each such server by engine, where it is declared and how it is reached. **Ask each time** takes it back, and its next changing call asks again. A call already on its way goes as sent.
- The same name declared elsewhere or reached another way is asked about anew.
- The driver decides on a tool from a fresh reading of the server's tools, and runs it only if a second reading after the decision still lists it, with the same read-only mark (`AppCatalogue.authorize`).
- The record a document is tied to names the step whose app it is (`AppBinding.call`). Its approvals are for that step, marked as the app's.
- A step's frame shows only once its call runs, never while the engine's approval of that call waits, nor once declined (`appShown`, `src/ui/conversation/requests.ts`).

</details>
