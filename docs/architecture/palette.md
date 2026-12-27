# The search box

Cmd+K (Ctrl+K off a Mac), the command key tapped twice, or a press on Matter's mark opens the bar: one box that finds Matter's places and every [quark](../glossary.md#quark)'s items (sessions, repositories, threads, and the actions they offer) and asks Matter. It is the [search box](../glossary.md#search-box), `Palette` in the code, held by the mark (`Nucleus`, `src/renderer/Nucleus.tsx`), centred over the windows, which a scrim dims and which take no keys while it is open. With nothing typed it shows the mark's menu under its field (`MatterMenu`): the quarks, what needs the person or works, window layouts, updates, Matter, Marketplace and Settings. Typed, it lists what matches, the best first, and, last, Ask Matter with the words, which only the person selects (Tab, a click, the arrows): with nothing matching, Return does nothing. Tab asks Matter at any time but over a row's actions, whose words are hidden; → at the end of the words shows a row's other actions. The words sent show in Matter's conversation at once, kept through a reload. The bar closes only as it is put away (Escape, a press outside, its keys again): a press on what takes no focus in it gives its field the focus back. The one the empty stage opened by itself goes as a window or a card comes, until the person types in it. The command key tapped twice in a web page, a quark's or one an agent shows, opens it too (`watchCommandTaps`). On a phone the menu is home instead, with the box in its dock.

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

A place opens directly in the window from the index main sent it. For anything else, the window sends an entry ID and generation, and main executes the target stored in its own stamped copy.

## Rules

- **Small, whole-index replacement in memory.** Each quark's index is capped at 500 entries and 256 KB of JSON (`PALETTE_LIMITS`, `src/sdk/palette.ts`) and carries titles, kinds, keywords, and targets—never full contents. Typing ranks in memory with no per-keystroke quark RPC; anything omitted from the index is reached through the quark's full search (`Palette.search`), listed last.
- **Validated against the running package.** Before main accepts a published index, every `place`, `method`, and `operation` target is checked against the quark's declared views, methods, and tools and their schemas (`paletteProblem`, `src/quark-host/run-events.ts`). Invalid indexes are rejected whole and the previous accepted index stays.
- **Stamped and generation-checked.** Main stamps each accepted index with `{ installation, revision, run, generation }` (`Palettes`, `src/server/palette.ts`) and pushes updates to the page at most once per beat (`PUSH_MS`, 100 ms).
- **Declared targets, never window callbacks.** Entries name a declared `place`, `method`, or `operation`. A `place` opens in the window (reusing an existing window of that quark via `planReusing`); a `method` or `operation` runs on main by `(entryId, action, generation)` against main's stamped copy and is refused if the index moved (`PALETTE_STALE`) or the publishing run restarted.
- **Same dispatch and permissions as any call.** Methods (`Router.call`) and tools (`AgentTools.runTool`) run only while the quark is running, through the same allowed-action checks and gates as any call ([A call's path](calls.md)).
- **Index lifecycle follows the quark.** A stopped quark keeps its last index visible (dimmed); removing the quark or installing another installation/revision drops it (`follow`).
- **Commands vs entries.** Quark-wide actions belong in `defineCommands`, not palette entries. Running quarks' open/run commands appear in the search box regardless of which window is in front, while their keyboard shortcuts still follow window focus.

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| A quark publishes an unknown view/tool or invalid params/input | The quark's previous accepted index, if any | Rejects the new index whole and logs the reason in the quark's log. |
| The index or publishing run changed while choosing | "That changed while you were choosing." (or restart message) | Refuses the operation (`PALETTE_STALE` or restarted-run refusal). |
| A place picked just after a package replacement | The window opens, or "This page can no longer be opened." with a way back | Places aren't checked against the index; missing views fail `UNKNOWN_VIEW`. |
| The quark is off or starting | Entries dimmed; choosing one opens the quark's settings | Refuses any operation sent anyway (`QUARK_NOT_RUNNING`). |
| The quark no longer declares the tool | "That tool is no longer available." | Refuses (`UNKNOWN_OPERATION`). |
| The operation fails | The quark's error message | Surfaces it via `paletteOutcome`, stripping agent-only guidance. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| SDK publish API, limits, fitting | `src/sdk/palette.ts`, `src/sdk/backend/services.ts` |
| Host validation against running manifest | `src/quark-host/run-events.ts`, `src/quark-host/rpc.ts` |
| Main-side index store, stamping, dispatch | `src/server/palette.ts`, `src/server/host-handlers.ts` |
| Renderer entries, ranking, recency, execution | `src/renderer/palette/`, `src/renderer/Commands.tsx`, `src/renderer/window-requests.ts`, `src/renderer/shortcuts/registry.ts` |
| The bar, its menu, and the mark over it | `src/renderer/Nucleus.tsx`, `src/renderer/WorkspaceMark.tsx`, `src/renderer/MatterMenu.tsx`, `src/renderer/mark-place.ts` (`barMark`) |
