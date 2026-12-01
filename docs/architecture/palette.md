# The search box

Cmd+K (Ctrl+K off a Mac) opens one box that finds Matter's places and every [quark](../glossary.md#quark)'s items: its sessions, repositories, threads and the actions they offer. It is the [search box](../glossary.md#search-box), `Palette` in the code.

```mermaid
flowchart TB
    Q["A quark's backend"]
    H["The host checks it<br/>against the package"]
    S["Main keeps the latest,<br/>stamped"]
    B["The search box"]
    O["The place opens"]
    R["Main finds the target<br/>in its own copy"]
    G["The gate, as any call"]
    Q -->|"Palette.publish"| H
    H --> S
    S -->|"one index a beat"| B
    B -->|"a place"| O
    B -->|"an entry's ID"| R
    R --> G
```

A place opens in the window from the index main sent it. For anything else the window names an entry, and main runs what the index it stamped holds.

## Rules

- **An index is small and replaced whole**: 500 entries, and 256 KB for the entries' JSON (`PALETTE_LIMITS`, `src/sdk/palette.ts`). It holds titles, kinds and places, never contents.
- **Every target is checked against the running package** before main keeps it: a place must be one of the quark's views with params that fit, a method or tool must be declared with input that fits. An index that doesn't fit isn't kept, and the last one main accepted stays (`paletteProblem`, `src/quark-host/run-events.ts`).
- **Main stamps each index** with the [installation](../glossary.md#installation), [revision](../glossary.md#revision) and a generation that grows with every publish (`Palettes`, `src/server/palette.ts`).
- **An index stays while its quark is stopped**, its entries dimmed, and goes once the quark is removed or another revision installed (`follow`).
- **A method or tool runs by entry ID and generation alone.** An index that changed since refuses it (`PALETTE_STALE`).
- **An operation runs only while its quark runs**, through the same allowed action and checks as any call ([A call's path](calls.md)).

## Why it is shaped this way

- **A small index, searched in memory.** Typing has to feel instant, and results must never jump: over 4,000 entries, a keystroke ranked in 1.9 ms at the median on an Apple-silicon Mac. Turned down: asking quarks on each keystroke, as [gluon](../glossary.md#gluon) search does, which runs the quark's code per query. Cost: what an index leaves out is found by the quark's own full search, offered last in the list ([decision](../decisions.md#the-search-box-searches-a-small-index-each-quark-keeps-in-memory)).
- **An entry names a declared target, never code.** A pick of a method or a tool runs through the dispatch every call takes, with its allowed action; a pick of a place opens it. Turned down: callbacks the window runs. Cost: an entry can do only what one of its quark's views, methods or tools does ([decision](../decisions.md#a-search-box-entry-names-a-declared-target-never-code)).

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| A quark's index names a view or tool it doesn't have, or input that doesn't fit | The quark's last accepted index, if any | Keeps nothing of the new one, and writes why in the quark's log. |
| The index changed while the person chose | "That changed while you were choosing." | Refuses an operation's pick (`PALETTE_STALE`). |
| A place picked from an index the quark's new package hasn't replaced yet (up to 100 ms after it was replaced) | The window at that place, or "This page can no longer be opened." with a way back where the new package's view doesn't take its params | Opens it as published: a place's pick isn't checked against its index. A view the package doesn't have is refused (`UNKNOWN_VIEW`). |
| The quark is off or starting | Its entries dimmed, with why. Choosing one opens the quark's settings. | Refuses a pick sent anyway (`QUARK_NOT_RUNNING`). |
| The quark no longer has the tool | "That tool is no longer available." | Refuses (`UNKNOWN_OPERATION`). |
| The operation fails | Its quark's message | Shows it, without a tool's guidance for agents (`paletteOutcome`). |

## Reference

<details>
<summary><b>What a quark publishes</b></summary>

`Palette.publish(entries, { search? })` (`src/sdk/backend/services.ts`) replaces the quark's index, and sends nothing when it equals the last. Targets are made by ref: `Palette.open(view, params)` and `Palette.run(method, input)`, with `Palette.search(view, param)` for the full search. The kit fits the index first (`fitPalette`, `src/sdk/palette.ts`): text is trimmed and cut, and the list cut to the limits, keeping the quark's order as priority. Main checks what it receives with `palettePublishSchema`, carried as the `Palette` message (`src/quark-host/rpc.ts`).

An entry has an `id`, a `title`, a `kind` ("Session", "Repository"), an optional `detail`, up to 8 `keywords`, a `target`, and up to 8 more `actions`, each with a target of its own (Tab or → shows them). A target is one of:

| Kind | What it does |
| --- | --- |
| `place` | Opens one of the quark's views with its params |
| `method` | Calls one of the quark's methods with its input |
| `operation` | Runs one of the quark's tools by its declared name, with its input |

On the wire, a method target is `{ kind: "method", service, member, input? }`. `search: { view, param }` names the quark's own full search: a view that takes the query as that param.

A quark-wide action is a command (`defineCommands`), with its keys and a row in Shortcuts, never an entry. A running quark's open and run commands are in the search box whatever window is in front. Their keys fire only while its window is in front, and a window's own commands stay with that window (`src/renderer/shortcuts/use-shortcuts.tsx`; [decision](../decisions.md#the-search-box-lists-a-running-quarks-commands-whatever-is-in-front)).

| Limit | Value |
| --- | --- |
| Entries | 500 |
| The entries, as JSON | 256 KB (the search route and main's stamps are beside it) |
| Actions per entry | 8 |
| Keywords per entry | 8, of 40 characters |
| Title, kind, detail | 120, 40, 160 characters |

</details>

<details>
<summary><b>What main keeps and sends</b></summary>

`Palettes` keeps each quark's latest index, stamped by the host as it accepted it. Matter's window reads them whole (`matter.palette.snapshot`), then hears each quark's index as it changes, or that it is gone (`matter.palette.subscribe`). A quark that publishes on every change sends the window its latest index once a beat (`PUSH_MS`, 100 ms).

When the installed quarks change, `follow` drops the index of a quark removed, or of another installation or revision.

</details>

<details>
<summary><b>Running a pick</b></summary>

A place opens in the window (`paletteActs`, `src/renderer/Commands.tsx`). It takes the quark's window the person is in, or was in last, rather than opening another, as a notification does (`planReusing`, `src/renderer/window-requests.ts`). Anything else goes to main as `matter.palette.run` with the quark, the entry, the action and the generation the window read (`src/server/host-handlers.ts`). `Palettes.operation` (`src/server/palette.ts`) finds the target in its own copy, and main runs it:

- a method as the person's call, in the run that published the index (`Router.call`);
- a tool by its name (`AgentTools.runTool`, in that run too), its answer read by `paletteOutcome`: done, its coded failure, or its first words.

Either runs in the run that published the index (`Palettes` keeps it with the index): an entry read from a quark that has started again since is refused with "<Title> has started again since.", as a card's call is.

</details>

<details>
<summary><b>The box in the window</b></summary>

`src/renderer/palette/`. Matter adds its own entries beside the quarks' (`entries.ts`): its commands, every connected computer's copy of each quark with a window, at any version, opened on that computer, its icon and name in the row where several have the quark or the person isn't at that computer (`quarkEntries`), Settings' pages and rows, window layouts, themes, backgrounds, the conversation and the Marketplace. A Matter command says whether the box lists it (`searched`, `src/renderer/shortcuts/registry.ts`): Search Matter never, since it would only open the box again; Find in the conversation only while a conversation is in the window in front, and picked there, it finds in that conversation.

- **With a word typed** everything it found is one list, the best match first and selected, then the more used, then the order they came in, 60 rows at most (`sectionsOf`, `rank.ts`): what the person meant is under their hand, and the list stays at its top. With no kind picked, it ends with a row per quark's own full search.
- **With nothing typed**, sections show in one order: Recent, Actions, Items, Quarks, Settings (`SECTIONS`), 60 rows each at most.
- **With nothing typed and no kind chosen**, up to 5 latest picks show first, then up to 8 items, the most used first. Typing finds each word as a run of a name's letters or the first letters of its words, nothing looser (`src/text-match.ts`), names before anything else (`scoreEntries`), and the selection stays on its entry while the index changes (`keptSelection`).
- **A row** is its glyph (a quark's own, or Matter's for each kind of its own: a setting, a theme, a background, each command), its name, and at its end the keys of a command that has some, as the person set them (`shortcut`, `entries.ts`). A setting named as its page is that page's row, never a second one.
- **Picks are remembered** in this window's storage (`matter.palette.uses`), 200 at most (`REMEMBERED_USES`, `uses.ts`). A store it can't read starts empty, as it is only an ordering.
- **The keys**: Mod+K (`src/renderer/shortcuts/registry.ts`). Off a Mac, a terminal keeps Ctrl+K for its shell.

</details>
