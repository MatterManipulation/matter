# Kit changes

What a quark must change for a version of Matter's dev kit, newest first. Each `## Kit` heading is a kit version, the UTC date and hour it was made; its `### Breaking` entries say what a quark changes, and a version without them needs nothing. What the kit has is in `matter_quark_guide` and `docs/quark-contract.md`. `## Unreleased` stays empty. A quark's `kit` in quark.json names the version it was last made for: to bring it up to date, make the changes of the sections newer than it, then set `kit` to the newest.

Until Matter's first release this file holds one section, the kit as it is: Matter was rebuilt on Effect, and nothing earlier is supported. A quark written for an earlier kit is brought up to date from the guide, not from notes. Changes are recorded here from the first release on.

## Unreleased

## Kit 2027.01.02.13

The kit as Matter's first release has it. Nothing to change from: a quark is written for this kit from the guide. Since 2026.12.30.03, nothing to change:

- A `ScheduleView`'s `check` has `pages`, the web pages it reads, by address.

Since 2026.12.28.22, nothing to change:

- On a phone `ActionMenu`, `MenuField`, `ModalPanel` and `ConfirmModal` draw as one sheet that rises from the page's foot. A finger held on the thing with `useActionMenu`'s `target` opens its menu, by `onTouchStart` in `target`: a hold of the quark's own can go. `ActionMenu` takes `name` and `detail`, which head that sheet.
- `useInHand()` (`@matter/ui`) says whether the page is a phone's, compact and under a finger.
- `TYPE_AND_SHAPE_VARIABLES` has the sizes: `--matter-size-*`, `--matter-row`, `--matter-row-tall`, `--matter-gutter`, `--matter-target`, `--matter-bar` and `--matter-bar-room`, each with a value on a computer and one on a phone. A size of the quark's own for a phone can go.
- `defineUi` takes `layout` (`LayoutProps`), which stays mounted while the view inside it changes.
- `WindowLead` may say `quiet: true`.
- `useFullPage(bare, onBack)` lets a view run under its page's head and bar on a phone, and takes both away while `bare`; `--matter-head-room` is what it leaves free under the head.
- `useSidebar().showList()` returns to the list on a phone, as Back does: for a view whose item was closed or deleted under it.
- `SidebarLayout` takes `endPanelIcon`, the glyph an item's head has for the end panel's page on a phone.
- `HandRow` (`@matter/ui`) is a list's row on a phone, for a quark with none of its own to restyle.
- `testFrame({ hand: true })` (`@matter/testing`) draws a view as on a phone: `useInHand`, a `SidebarLayout`'s pages, the bar.
- `IconName` has `paste`, `selectAll`, `clear` and `fileDiff` (Lucide's `clipboard-paste`, `text-select`, `eraser` and `file-diff`), and `openWindows`, two windows one over the other.
- `Agents.open` takes `opens`, the place in the quark's window that shows the agent's conversation (`Palette.open(views.thread, { id })`): Matter opens it there from its menu, a phone's home, a card or a notice, before any window has drawn it.
- `AgentConversation` takes `after`, one thing the quark says of the turn that ended, drawn after the last answer and scrolled with it.
- The build refuses `[data-hand] .x`, which a quark's `@scope` keeps from matching: write `[data-hand] :scope .x`.

Since 2026.12.28.11:

- `window.matter.updates.apply` is gone: a quark that calls it no longer type-checks, and one already built fails at that call. A quark has nothing to call in its place. The person takes Matter's update from **Updates** in Matter's menu; `window.matter.updates.snapshot` and `subscribe` still say when one is ready.
- `window.matter.devices.unpairOthers` is gone the same way: call `window.matter.devices.unpair(id)` for each device but the one its page is on (`window.matter.devices.here`).
- A tool in a quark's manifest, as `window.matter.state()` gives it, no longer has `icons`, `execution`, `annotations.title` or `annotations.idempotentHint`. No build ever wrote them, so they were always absent: take out what reads them.
- `TestGluonShowing` (`@matter/testing`) is now the type a held item's row draws, so a `live` one a test gives may carry `newer`.

Since 2026.12.22.01:

- `ScheduleRepeat` may be `{ kind: "minutes", every }`, for a check: a schedule whose script Matter runs in the agent's place. `ScheduleView` carries optional `check` (the quarks and connectors it reads) and `agent`, and its `last` may be `checked` or `stopped`. Nothing for a quark to change.
- A quark's `read: true` tools can be called by an agent's script again and again with no agent at work, so a tool marked so must only read.

Since 2026.12.19.19:

- `AgentConversation` takes `beside` (`Beside`, now exported): a window with a place of its own beside the conversation gives it, and every held item's Beside opens there in place of the conversation's own pane.
- A step and an item of the same quark show its icon once in a conversation: under its own quark's step a held item's chip and its open card's head draw without their icon tile, matched by the quark's installation. Nothing for a quark to change.
- Guidance and comments that named **Settings → Agent** name **Settings → Providers**, the page's new name. No type changed.

Since 2026.12.09.12:

- A quark may hold only `skills/` (no backend, UI, or themes).
- `QuarkDescriptor` carries optional `savedSecretRows?: string[]` (setting row keys with stored secrets, never values) for Settings.

Since 2026.12.08.23:

- Interrupted `AgentEntry` turn records carry optional `cutOffKind: "clean" | "crash"`, and `AgentState` carries optional `cutOffHeld` (the cut-off turn ID currently held waiting for Continue).

Since 2026.12.06.08:

- `AgentEntry` compaction records may report `trigger: "idle"` for background idle compaction, and `AgentState` carries optional `usage.autoCompactThreshold`, `compacting`, and `cacheExpiresAt` fields.

Since 2026.12.05.17:

- A method's `tool` may say `picturesFor: "agent"`, for a tool whose pictures the agent checks its own work by: the model gets the pictures its calls attach as before, and the person's conversation draws none of them.
- A gluon kind's `describe` may answer `newer`, the ID of the item of its kind that supersedes it (a newer version or round): the panel beside a conversation showing the item goes to that one by itself.

Since 2026.12.04.15:

- `IconName` has `redo`, Undo's pair (Lucide's `redo-2`): a quark's Redo draws it rather than an arrow or Reload.
- The call fields of Matter's card turning an allowed action on (`PermissionCard`) carry `path`, for a value keyed `path`, which the card shows first and whole.
