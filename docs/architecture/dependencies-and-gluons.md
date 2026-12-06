# Quarks that use each other, and gluons

One [quark](../glossary.md#quark) can call another's methods, as a project asks a terminal to open, and hold another's live items, as a project holds a coding session. Matter sits between them.

```mermaid
flowchart TB
    P["The provider's process"]
    CP["Its contract package<br/>public/, matter/contract"]
    C["The consumer's process"]
    M["Matter (main)"]
    P -.->|"ships"| CP
    CP -.->|"built against"| C
    C -->|"a call, Use"| M
    M -->|"checks fit, then Invoke"| P
```

The [contract package](../glossary.md#contract-package) serves the build only. Every call goes through [main](../glossary.md#main).

```mermaid
sequenceDiagram
    participant H as The holder's window
    participant G as Matter's page
    participant M as Main's gluon hub
    participant O as The owner's process
    H->>G: draw these references
    G->>M: watch them
    M->>O: describe, once per gluon
    O-->>M: title, status, needs you
    M-->>G: the description
    Note over G: the row, and the owner's<br/>component in the box
    O->>M: changed
    M->>O: describe again
```

A [gluon](../glossary.md#gluon)'s holder keeps only references. Its owner draws it.

## Rules

- **A drawn gluon counts its owner on screen.** The owner's view in `ViewSlot` holds a lease in the page's shared visibility count while its box and containing window show, and releases it when either leaves. Its owner needs no window open for its paced checks to run ([the page's state](shell.md#rules)). A closed row or a picker result that draws no owner view holds no lease.

- **A quark reaches another only through the provider's contract package**, `@matter/<provider>` (`src/sdk/build/contract-identity.ts`).
- **A consumer uses one version of each interface.** Its build records each member's fingerprint (`contractsOf`, `src/sdk/build/declared-contracts.ts`).
- **Main binds a consumer only to a provider that runs and fits** (`binds`, `misfit`, `src/quark-host/dependencies.ts`). An added member fits. A changed or missing one doesn't.
- **Every dependency is optional** (`dependencyPlan`). A consumer runs without a provider that is missing, off, failed or doesn't fit. Only a cycle fails.
- **The owner knows where it draws.** `QuarkGluon` derives `place` from `fill`: a small box is a `preview`, a holder-sized box a `pane`, the item in use. The host passes `framed` when Matter's frame already names the item, says its state and opens its window, so the owner draws only what those don't say; a quark's `GluonBox` supplies its own. Previews must leave live surfaces where they are.
- **A gluon's owner draws it, wherever it is held** (`src/renderer/ViewSlot.tsx`). Holding grants nothing: a holder reads the item's data through the owner's contract.
- **Only main writes whose a gluon is.** A quark holds a provider's item through `Gluons.ref`, which main answers with the provider's ID, installation and title as it knows them (`ref` of the `Gluons` service, `src/quark-host/gluon-hub.ts`). An item the agent behind a call names, of any quark, it holds through `Gluons.named`, the same answer without a contract: main checks only that the call is one the quark is answering for an agent (`process-natives.ts`), since holding grants nothing.
- **Main keeps one watch per gluon** and asks owners to describe what is watched, and once, without a watch, an item a consumer holds with `Gluons.ref` (`src/quark-host/gluon-hub.ts`).
- **A gluon's limits have one owner** (`gluonFields`, `src/sdk/gluons-schema.ts`): an ID of 512 characters, a title, status and query of 200, counted in code points at every boundary one crosses.
- **A held item in a conversation is one card** (`GluonCard`, `src/ui/gluons/GluonCard.tsx`): Matter's head (the quark's icon, the live name and status, Open beside and Open in the quark as icons) over the owner's framed preview, which an owner with nothing more to say leaves empty. A reply draws each item once, under the last of its calls that brought it (`heldOnce`, `src/ui/conversation/held-once.ts`); a sent message's cards are one line, their two icons shown over the status only when reached for (`conversation.css`, as Code's thread rows show their quick buttons).
- **A held item in a conversation opens beside it, in one place** (`HeldBeside`, `src/ui/conversation/HeldBeside.tsx`), whichever way it came: the conversation gives every card it draws, in the box's peek, a message or a call's answer, one `BesideContext` (`src/ui/gluons/beside.ts`), and `ConversationAt` keeps the one item shown. While it is beside, its card's preview folds. Once its owner's `describe` names a `newer` item, the panel shows that one instead, by itself and on through each newer one; Close still gives the focus back where the panel was opened from. It takes the side question's slot while open; a side question asked after takes it back. A side question, and a list in a quark's own window, open nothing beside. The person drags the panel's edge to size it, as T3 Code's panel: one share of the width for every conversation, kept in the window's storage, between a fifth and seven tenths; the arrows move it, and a double-click or Home gives back two fifths (`SideDivider`, `src/ui/conversation/SideDivider.tsx`). A narrow window stacks the two and has no edge to drag.
- **A list's Undo, open picker and dragged row belong to one list**: `GluonList` draws an instance per `listKey` (`src/ui/gluons/GluonList.tsx`), so one holder's Undo can't write into another's.
- **A window bundles no value of another quark's contract**, however its import is written: the build checks each bundled file by the package that holds it (`windowContractRefusal`, `src/sdk/build/contract-owners.ts`).

## Why it is shaped this way

- **Every dependency is optional.** A quark's `start` doesn't wait for its providers. Turned down: required dependencies. Cost: every call to a provider can fail, and the consumer shows it. ([decision](../decisions.md#every-dependency-between-quarks-is-optional))
- **The consumer pins the version in its source** (`uses: [counter.v1]`), so a provider adding v2 never moves it. Turned down: serving every version at once. Cost: a provider keeps an old version while one needs it. ([decision](../decisions.md#interfaces-between-quarks-carry-a-version-and-a-fingerprint))
- **The owner draws, and Matter keeps no list of who holds what.** Turned down: a Share menu, and links from an item to its holders. Cost: a holder learns nothing when a held item changes. ([decision](../decisions.md#a-gluon-is-drawn-by-its-owner-wherever-it-is-held))
- **Every held item in a conversation opens in the panel beside it.** Turned down: opening the owner's window beside the conversation's, which needs room for two windows, and a drawer of Code's own for a device. Cost: one item beside at a time. ([decision](../decisions.md#quarks-and-their-processes))
- **A gluon reference names the owner's [installation](../glossary.md#installation)** (`gluonRefSchema`, `src/sdk/gluons-schema.ts`). A quark installed again may reuse an item ID, which an old reference must not reach. Cost: old references then show as removed. ([decision](../decisions.md#a-gluon-reference-names-the-owners-installation))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| A provider isn't installed, or is off | Nothing: the person chose it | Calls to it fail `DEPENDENCY_UNAVAILABLE`, naming it |
| A provider failed to start, or crashed | "Optional quark failed to start: Y", after a crash too (as built; not decided). One already failed when the consumer's start is planned: "It runs without Y, which isn't running" | The same. A call in flight carries `detail.mayHaveRun`. The consumer runs. |
| A provider lacks the version the consumer was built for | "It runs without Y until Y is updated", or until the consumer is | `misfitRefusal` names which side to update |
| Two quarks need each other | "It and Y need each other" | Both fail |
| A gluon's owner is off, failed, or can't describe it | Off: "Y is off" with **Turn on**. Failed: "Y is unavailable", with no button. Can't describe it: the saved title with **Try again** | Asks again when it can, and once the owner is ready |
| The item is gone | "No longer in Y", until **Remove** | Keeps the reference |

## Reference

<details>
<summary><b>Names a quark writes, and names Matter derives</b></summary>

A quark's code names its services and tools locally (`workspace`, `add`). Matter derives `<id>.<name>` and the tool name `matter_<id>_<name>` from the quark they belong to. A consumer's dependencies come from the manifest's `optionalDependencies`, which the declaration reader derives from each contract version's declared provider (`src/sdk/build/declared-contracts.ts`).

The build derives each package's `exports` and `optionalDependencies` from its `defineQuark` declarations. `contractsOf` refuses a quark serving another provider's contract, and a consumer using two versions of one interface. A contract's built `package.json` names its quark (`matterQuark`, `CONTRACT_OWNER`).

</details>

<details>
<summary><b>Contracts in the build</b></summary>

The contract travels in the provider's package: its source's `public/`, copied by the build to `matter/contract` (`src/sdk/build/package-manifest.ts`). How builds receive them, and which copies are refused, is on [How a quark is built and tested](kit.md).

</details>

<details>
<summary><b>Whether a provider fits</b></summary>

`misfit` (`src/quark-host/dependencies.ts`) compares, for each interface a consumer uses, the version its source names and every member it was built against, with the fingerprint the provider exports now. It answers the first interface that doesn't fit:

| `kind` | When |
| --- | --- |
| `changed`, `removed` | The provider exports that version without a member as the consumer was built against. `stale` says which side was built with the older kit. |
| `moved-on` | The provider offers a newer version and not this one: the consumer's source moves |
| `behind` | The provider offers only older versions, or none |

`misfitRefusal` turns it into the call's failure ("X runs without Y until …"), the consumer's warning ("It runs without Y until …") and the agent guidance. `binds` is the one rule for the host's bindings and for which dependencies can make a cycle.

A provider that isn't installed or is off raises no warning: that is the person's choice. One that failed, or doesn't fit, warns on its consumer (`dependencyPlan`, "It runs without Y, which isn't running", for a provider already failed when the plan is made; "Optional quark failed to start", `refreshWarnings` in `Bindings`, `src/quark-host/bindings.ts`, for one whose status is failed, whether its start failed or it crashed later).

</details>

<details>
<summary><b>Calls between quarks at run time</b></summary>

A consumer calls through `Use` and follows a provider's state through `Follow` (`NativeRpcs`, `src/quark-host/rpc.ts`). Main checks the route, stamps the caller and holds the call's place as for any call. Nothing of the consumer's binds the provider: main routes each call to the provider running now (`connectDependents`). A provider that stops under a call fails it `DEPENDENCY_UNAVAILABLE`, with `detail.mayHaveRun` saying whether it reached the provider. The rest of the path is on [A call's path](calls.md).

Consumers start alongside their providers (all of `dependencyPlan`'s order at once, `src/quark-host/quark-host.ts`). A consumer's binding to a provider stays unbound until that provider is ready. After a provider's loss it is unbound the same way, until the provider runs again. Consumers stop before their providers (`stopOrder`), without waiting on a slot in a dependency cycle with them.

</details>

<details>
<summary><b>Holding a provider's item</b></summary>

A call answers plain data, so `Gluons.ref(version, kind, id)` turns a provider’s returned ID into a reference, which crosses as `GluonRef` with the version's route (`src/sdk/backend/services.ts`).

1. Main checks the contract route and offered kind (`GLUON_KIND_UNKNOWN` names those it does).
2. The hub describes the item once, in the owner’s turns, without opening a watch (`describeNow`). A missing item fails `GLUON_GONE`; a stopped provider fails `DEPENDENCY_UNAVAILABLE`.
3. Main stamps the provider’s identity and returns the reference.

The reference is described again after its owner restarts and shows as removed after uninstall. `startQuark` answers from the test’s `gluons` with the same checks (`src/testing/stand-in-gluons.ts`).

</details>

<details>
<summary><b>Offering a gluon</b></summary>

The owner implements `Gluons.of(kind)` (`src/sdk/backend/services.ts`), whose service is `gluons-<kind>`. Its process serves those methods, so main reaches them with ordinary calls and their deadlines:

| Method | Answers |
| --- | --- |
| `find` | One page of `{ id, title }`, at most 50, and whether there are more |
| `describe` | The title, one status line and whether it needs the person, or `{ gone: true }` for known absence |

Both hooks wait for stored items to load and answer within their fixed 30 s, from what the quark holds. Failed loading or incomplete discovery needs the owner's coded failure, never `{ gone: true }`.

The owner says one changed with `Gluons.changed(kind, id?)`, which crosses as `GluonChanged`. With no `id`, every watched gluon of the kind is described again. No holder hears of a change: only Matter's page does. The sizes are `GLUON_LIMITS` (`src/sdk/gluons.ts`), counted in code points, and one set of field schemas holds every boundary to them (`gluonFields`, `src/sdk/gluons-schema.ts`): the owner's hooks, a reference and the change notice.

</details>

<details>
<summary><b>Main's gluon hub</b></summary>

`Gluons` (`src/quark-host/gluon-hub.ts`) is one of the host's services, for as long as Matter runs, and hears each state the host publishes. It keeps one watch per gluon for everyone who watches it, Matter's page among them (`matter.gluons.watch`, at most `GLUON_LIMITS.watches`, whose states it keeps in `shown` for the page to follow). It describes what is watched, while its owner runs, again when its owner says it changed, and a failed one again at the person's Try again (`matter.gluons.retry`); an item held with `Gluons.ref` it describes once, without a watch (above). Each describe is a fiber, interrupted when its answer would no longer count. A watch is a pure step (`startWatch`, `stepWatch`, `src/quark-host/gluon-watch.ts`). One owner runs at most 8 describes at once (`DESCRIBES_AT_ONCE`). Main pushes the page each change of `shown` as it comes, with no batching per tick (`src/server/window-pushes.ts`): one push per describe that answers, so the pushes are bounded by what is watched (at most `GLUON_LIMITS.watches`) and how fast owners answer (8 describes at once each).

The hub routes searches to each owner's declared gluon service (`matter.gluons.search`); a newer search of a quark, from anyone, interrupts the one before. `matter_gluons` searches through the same hub.

</details>

<details>
<summary><b>Drawing a gluon</b></summary>

The page draws a gluon as it draws a [card](../glossary.md#card) (`src/renderer/ViewSlot.tsx`), with the owner's component in the owner's scope. A component that fails to draw shows its failure in its own box, with **Try again**, and the holder keeps working. A reference under another installation of the same quark shows as removed. A holder can draw a standalone `GluonBox` from `@matter/ui`. Its `fill` option leaves sizing to the holder and scrolling to the owner.

Every box, list, picker and row in `src/ui/gluons/` draws through the `GluonHost` Matter's page gives all its windows, quarks' included (`src/renderer/gluon-host.tsx`). One function there, `gluonShowing`, reads a watched gluon's state against its quark as it runs now (`quarkStanding`, `src/sdk/quark-standing.ts`, which the slot reads too). The row's words are `statusOf` (`src/ui/gluons/held-item.tsx`).

A chip's peek in the message box is placed as Matter's menus are (`keepPlaced`, `src/ui/menu.tsx`, by `placeMenu`): over its chip, or under it where there is more room, capped to the room and moved inside its window.

The picker searches, through main, each quark `gluonSearchReach` names, as `matter_gluons` does. It watches the items it lists, so each shows its owner's `status` beside its title. A quark that answers with nothing isn't listed; when none has anything, one line says so. Until the search of the words typed now starts, the list before stays shown with no row chosen, so Enter toggles nothing; then it toggles the chosen row of that answer. A press on a row toggles the row it lands on. It asks a quark again once when another caller's search replaced its own (`GLUON_SEARCH_SUPERSEDED`).

</details>

<details>
<summary><b>Gluons in messages and tool answers</b></summary>

A message carries `GluonRef`s beside its files: the window's `send`, `AgentMessage`, the transcript's `user` record. `src/agent/context-text.ts` turns them into pointer lines (`gluonLines`, `src/sdk/gluons.ts`, which holders use for their own agents too), naming each quark by its ID.

A quark tool's answer marks its own items with `Call.attach({ gluon: { kind, id } })`, carried on its `Invoke` answer and marked by main in its `_meta`. The endpoint stamps them (`markedGluons`, `src/quark-host/cards.ts`) and sends them to the calling conversation along the cards' path, where they stay on the call's record.

</details>
