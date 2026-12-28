# The page's state

Matter's page mirrors what main holds—and what every connected computer holds—in one atom per fact. A quark starting, an install failing, or a setting changing updates only the components reading that fact, leaving unrelated windows and conversations untouched.

```mermaid
flowchart LR
    M["Main"]
    F["One atom per fact"]
    R["The parts that draw it"]
    P["What the page itself holds:<br/>the window area, Settings' page,<br/>each quark UI's runtime"]
    M -->|"its answer, then its pushes"| F
    F --> R
    P --> R
    R -->|"a request, as an Effect"| M
```

## Rules

- **One atom per fact, subscribed before read.** Every main-owned fact is one page-wide atom (`pushed` / `heard` in `src/renderer/shell/main.ts`) that subscribes before requesting its snapshot so nothing drops in the gap. For whole-state pushes, the first push may win over a slow snapshot; for event channels (`heard`), updates arrive in order and buffer overflow escalates to Reload. Unchanged quark entries keep object identity (`sharing`, `matter-state.ts`) so a push for one quark never re-renders unrelated windows or conversations (`tests/shell-render-cost.test.tsx`).
- **Stream failures are values; fatal bugs escalate once.** Refused or unexpected initial reads surface as failure values without ending subscriptions so later pushes recover. Stream-breaking bugs write `brokenAtom`, caught by `ShellBoundary` with **Reload**.
- **Requests outlive components.** Saves, quark changes, search picks, and agent asks run via `asked` / `useRequest` (not component-scoped `Atom.fn`), so work finishes even if its window closes. Preferences apply optimistically and roll back to main's last kept value on refusal.
- **Page-scoped vs local state.** In-flight quark changes and refusals live in page-wide atoms keyed by installation (`quarkAskedAtom`, `quarkRefusedAtom`) so reopening Settings preserves state without bleeding across reinstalls; single-reader ephemeral UI state stays in React.
- **Visibility leases drive quark polling.** Every visible quark window, Settings page, and in-view gluon (`ViewSlot`) holds a lease in one shared count (`SeenQuarks.tsx`), gated by window and page visibility and forwarded to `Poller.every` via `Seen`.
- **Single overlay slot and unified dismissal.** `underTheMark` (`src/renderer/under-the-mark.ts`) shows one card at a time by priority: waiting answer → failed install → quark notification → finished turn → reporting installs. Person confirmations are modal (`Cancel` default); agent requests stay nonmodal. Escape and Android Back share one dismissal stack (`dismissTop`). On a phone a Settings page with a parent (a quark's page, a skill) names itself in the window's pill and puts its Back to the parent on that stack, so the pill's Back, Escape and Android Back go to the same place (`SettingsPane`, `useHeadPlace`).
- **Compact mode is pure geometry and pointer.** `isCompact` (`src/renderer/window-layout.ts`) selects one-window-at-a-time mode (title pill + sheet, bottom dock, home as root) purely from viewport dimensions and pointer coarseness—never OS/UA checks—preserving desktop floating/minimized state for wider layouts.
- **Appearance and isolated zoom.** Dark and Light modes remember their own last theme (`withMode`, `src/contract/look.ts`). Agent appearance changes trigger an Undo toast on pages painting that computer's look (`agentLooksAtom`). Page zoom (`zoom` × `density` in `appearance.json`) uses Electron's `isolated` zoom mode so Chromium's shared `Preferences` never overwrites it (`src/shell/matter-zoom.ts`).
- **Web view floor.** Requires Chrome 118 / Safari 17.4+ (where CSS `@scope` landed for quark style isolation; `src/renderer/floor.ts`). `URL.canParse` is the sole polyfill (`src/renderer/standard-gaps.ts`); older WebViews stop on an update screen.

### Window panels

`WindowFrame` owns sidebar and end-panel state through one `setShown` path (`useFramePanel`), shared by the header toggle and `useSidebar().showEndPanel()`:

```mermaid
flowchart LR
    H[Header toggle] --> S[setShown]
    Q[showEndPanel] --> S
    S --> W[Wide: remembered choice]
    S --> N[Narrow: temporary drawer]
```

## Computers the page reaches

The page separates the local **Device** (`deviceAtom`, `src/renderer/bridges.ts`—look, view preferences, external links, storage flush, computer roster, touch haptics/share) from each **Connection** (`src/renderer/connections.ts`—one computer's `{ id, name }`, bridges, and asset prefix). Every computer's facts, quarks, cards, agents, and Settings come from its Connection, never from the Device.

```mermaid
flowchart LR
  D[Device: look, view's preferences, links, roster] --- P[Matter's page]
  P --> H[here: the app's own computer, when there is one]
  P --> O[each other computer reached]
  H & O --> F[its quarks, cards, agents, Settings]
```

- **Phone pages have no local computer.** `Connections.here` is false in a phone WebView (`phoneDevice`, `src/renderer/phone-device.ts`): the frame draws immediately from its roster, keeps look/preferences in local page storage (`phone-kept.ts`), and connects via tickets. Remove answers `{ there }`: `unpaired` or `already` only on that computer's own word, else `unconfirmed`, as after 5 s with no answer or from an older app (`removedThere`, `phone-device.ts`). `useOnTheComputer` (`src/renderer/shell/connection.tsx`) gates desktop-only capabilities (native choosers, applying updates, dictation, web surfaces, and quark `Controller` mounting—which runs only on `here` in Matter's app window so backend UI asks are answered once).
- **Installation-keyed quarks and scoped windows.** Quarks are keyed by globally unique installation ID and stamped with their computer and origin-prefixed asset URLs (`placedState`). Every window renders inside a `ComputerScope` and persists `{ computer, view, params }` in `WindowArea.computers` so conversations, schedules, gluons, logs, and `openSettings` route to that computer.
- **Reach, presence checks, and away state.** `reach.ts` maintains one WebSocket per rostered computer in roster order using one-use tickets, presence checks + HTTP wake probes, and jittered backoff (paused offline, woken on foreground or network change). On drop, bridges retire immediately (`COMPUTER_AWAY`) while windows stay mounted on last-read state with inline away status and gated sends; in-flight messages enter the outbox (`resending` / `unknown`). Reconnecting swaps bridges and rebinds quark `RunPort`s in place; unpairing (`UNPAIRED_CLOSE` / `NOT_PAIRED_HEADER`) stops retries and purges cached data.
- **Resilient quark UI loading and sharing.** Dropped/stalled quark JS/CSS fetches retry with cache-busting query params (`askUntilArrived`, `src/renderer/ask-again.ts`). Peers running the exact same quark source (`sameSource`) reuse already-loaded UI modules and scoped CSS (`sharedUi`).
- **Device caches (metadata & phone transcripts).** Other computers' window-bearing quark metadata caches per computer (`kept-quarks.ts`, schema-validated, ≤64 KiB/computer) so frames render before reconnect. Only the phone app caches recent transcripts (`kept-conversations.ts`, IndexedDB: ≤200 entries / 256 KiB per conversation, 8/computer, 8 MiB total, 7-day TTL, allowlisted fields only, fenced deletion on Clear/Remove/Unpair).
- **Spanning quarks and remote files.** Quarks at the same source receive `QuarkPeersContext` (`useEverywhere`, `<On>`, `RunOn`) to read and navigate across computers while `useLastingCall` targets the active run. Remote `openPath`, `pickDirectory`, and `pickFile` stay inside Matter's page (`FileSheet`, `FolderChooser`) without touching the remote desktop.
- **Settings scoping and phone page refresh.** `DEVICE_PAGES` (Appearance, Chat, General's view, Connections' roster) work offline; computer pages stick to `settingsComputerAtom` (keyed per computer so drafts never cross-post) and gate controls while away. When a peer reports a newer release, a phone asks its shell (`matterDevice.computers.refresh`) for the updated page bundle.
- **Cross-computer aggregation.** Waiting cards, notices, finished turns, active conversations, and the search box merge all connected computers while routing actions back to each item's `ComputerScope` (tracking unconfirmed card answers in `lost-answers.ts`). Agent-opened windows stay on the agent's computer and show **Open in \<quark\>** on other devices.

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| Initial/fact read refused | Reason where applicable; empty otherwise | Keeps listening so the next push recovers. |
| Save refused | Notice with reason | Rolls optimistic preferences back to main's last kept value. |
| Unexpected remote error | "Something went wrong on \<computer\>." + **Show the log** | Opens remote quark or Matter log in `LogSheet`; logs locally. |
| Quark window throws | Isolated error panel + **Close \<quark\>** | Other windows keep running; starts closed next launch after 2 consecutive failures (`WindowBoundary.tsx`). |
| Channel overflow or fatal bug | "Matter's window stopped working" + **Reload** | Reload re-reads every fact anew (`ShellBoundary.tsx`). |
| Computer away vs unpaired | Away badge + gated sends (or "Pair again") | Away keeps windows mounted and retries; unpair stops retries and purges cache. |
| Quark UI fetch stalls/drops | Loading state, then error + **Try again** | Retries 3× with cache-busting query and again on reconnect. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Atom primitives, registry, connection scope | `src/renderer/shell/main.ts`, `registry.tsx`, `connection.tsx`, `use-request.ts`, `src/renderer/ShellBoundary.tsx` |
| Per-computer fact, state, agent, settings atoms | `src/renderer/shell/matter-state.ts`, `facts.ts`, `agent.ts`, `settings.ts`, `preferences.ts`, `appearance.ts`, `computers.ts`, `devices.ts`, `notices.ts` |
| Device, connections, reach/backoff | `src/renderer/bridges.ts`, `connections.ts`, `phone-device.ts`, `reach.ts`, `come-back.ts`, `computer-presentation.ts` |
| Window area, layout, compact, panels, leases | `src/renderer/use-window-area.ts`, `window-area.ts`, `window-layout.ts`, `WindowFrame.tsx`, `WindowBoundary.tsx`, `SeenQuarks.tsx`, `UnderTheMark.tsx` |
| Multi-computer runtimes, peers, caches, floor | `src/renderer/shell/runtimes.ts`, `clients.ts`, `kept-quarks.ts`, `src/renderer/quark-peers.ts`, `src/renderer/same-source.ts`, `src/renderer/ask-again.ts`, `src/renderer/kept-conversations.ts`, `src/renderer/phone-kept.ts`, `src/renderer/floor.ts`, `src/renderer/standard-gaps.ts` |
