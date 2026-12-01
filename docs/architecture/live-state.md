# Live state

A [quark](../glossary.md#quark)'s window shows what its backend holds, and changes the moment that does: a new row appears, a count moves, with no refresh. Some state lives only while a window reads it: a [state with an input](#a-state-with-an-input), below.

```mermaid
sequenceDiagram
    participant W as The quark's window
    participant M as Matter (main)
    participant Q as The quark's process
    W->>M: watch a state, under a name the window made
    M->>Q: Watch
    Q-->>M: frame 0: the whole value
    M-->>W: passed on, unread
    W->>M: call a method
    M->>Q: Invoke
    Q-->>M: frame 1: what changed
    M-->>W: passed on, unread
    Q-->>M: the call's answer
    M-->>W: the answer
```

After the first [frame](../glossary.md#frame), only what changed crosses.

## Rules

### What crosses

- **The backend's value is the one truth.** A window never writes state: it calls a method, and the change comes back as a frame.
- **A [watch](../glossary.md#watch) gets the whole value, then each change as its [operations](../glossary.md#operations)**, numbered from 0. A frame out of order, or one that can't be decoded, loses the [binding](../glossary.md#binding) of the quark's own UI. Nothing is patched over a gap.
- **A call that changed a state answers after main has its frame, and main pushes the frame to the page first.** The two then travel to the page apart and unordered: a window having the change when its call resolves is as built, not enforced.
- **A state is any JSON value.** An object or an array changes in place, and only what changed crosses. A number, a string, a boolean or null has nothing inside: it is set whole.
- **A state holds only what its schema accepts**, in memory and in a file. A write the schema refuses is the quark's bug: it dies, and the value stays as it was (`src/quark-host/quark-state.ts`).

### Who holds a watch

- **The window names a watch and holds the name before it asks main.** A frame or a loss that reaches the window ahead of main's answer is still its own. Main refuses a name that is open (`WATCH_NAME_TAKEN`).
- **The run's [port](../glossary.md#port) owns each watch and its value** (`windowPort`, `src/renderer/window-port.ts`): one watch per state, kept while a pane of that run is mounted or anything listens. A pane is anywhere Matter draws the quark's UI: a window's view, a settings page, a card, a gluon, the Controller. The last pane's unmount ends them. A Controller is mounted for the whole run, so for a quark that has one, a state a window read once is followed until the run ends.
- **A port binds again over its computer's new connection** (`rebind`): a window whose computer went away and came back keeps its run's port, and each state it follows is watched anew there, under a new name, from its first frame, its listeners keeping the value they last heard until it comes, so nothing is drawn anew and no window says "Starting". While the computer is away a watch it asks is refused as away, and waits for the return; that is no loss. A run or revision that changed there meanwhile binds anew.
- **A view that waits holds nothing.** It asks the port to say when to read again (`changed`): at a state's first value, its loss, or when one is let go. So a view that closes before its value came leaves nothing followed.
- **Under Matter's own boundary, a first value is drawn in the turn it arrives.** A part a view wraps in a `<Suspense>` of its own waits out React's 300 ms.
- **A window or settings page with nothing to draw says so.** By the timing rule (`useShownWait`) it shows nothing until the wait has lasted 400 ms, then the waiting line, "Starting <quark>" with Matter's dots. A card, a gluon and the Controller show nothing meanwhile.
- **Main refuses a watch for a quark that isn't running or a service its manifest doesn't declare.** No [allowed action](../glossary.md#allowed-action) is checked: a state [member](../glossary.md#member) declares none.
- **A watch is for the run its window is bound to**, as a [call](calls.md) is: main refuses one made for a run the quark has left.
- **A state read everywhere is followed once per computer** (`useEverywhere`, `everywhereOf`, `src/sdk/window/everywhere.tsx`): each computer's run of the quark at the window's source is read through that run's own port and the registry a row drawn under `<On>` for it reads too, so the list, a second list and the row share one watch there. While a view that reads everywhere is mounted, each other computer's run holds a pane, and while its window shows, a lease in that computer's count of its quarks on screen, so the read doesn't end at a change of view and that computer's quark goes on working; both end as the view unmounts or its window hides (the lease) (`quarkPeers`, `src/renderer/quark-peers.ts`).

### Matter's own settings

Every page hears the saved appearance, first-open progress, personal details and preferences as each is kept. The appearance push also carries the theme catalogue and its notices. Pages show their own changes while a save is in flight. [Saves replace the whole record](../decisions.md#matter-saves-each-setting-record-whole).

## Why it is shaped this way

- **A lost watch loses the binding of the quark's own UI.** Cost: one bad frame stops all of that quark's own UI updating until Reload ([decision](../decisions.md#a-lost-watch-loses-the-binding-of-its-quarks-own-ui)).
- **A value with nothing inside is replaced whole** ([decision](../decisions.md#a-state-is-any-json-value-and-one-with-nothing-inside-is-replaced-whole)). Cost: changing a state that is null now is a bug met as it runs.
- **A refused value is a bug, not a failed save** ([decision](../decisions.md#a-value-a-states-schema-refuses-is-the-quarks-bug)). Cost: a handler checks a person's input in its method's `input`.
- **The port owns a watch, and React's readers come and go.** Cost: a state read once stays followed, its frames applied unread, while any pane of that quark is mounted, which with a Controller is the whole run ([decision](../decisions.md#a-watch-belongs-to-its-windows-port-while-a-pane-of-its-quark-is-open)).
- **One boundary around a view, redrawn at a first value.** React holds a waiting view's own retry back until 300 ms after its fallback drew (`FALLBACK_THROTTLE_MS`). Cost: every pane of a quark redraws its boundary when one of its states first arrives ([decision](../decisions.md#a-pane-draws-one-boundary-and-redraws-at-a-first-value)).
- **One signal wakes a waiting view.** The pane redraws at it, and the hook's promise resolves at it, which is how React wakes a boundary Matter didn't draw (an author's own, or a view drawn in a test). Cost: `QuarkWindowPort` has one more member, which a port made by hand in a test must have ([decision](../decisions.md#a-waiting-view-holds-nothing-and-the-port-says-when-to-read-again)).
- **Changes travel as what changed.** One field of a 10,000-item list cost 1.09 MB and about 26 ms sent whole, and 154 bytes and under 1 ms as operations. Cost: Matter carries its own delta engine, and replacing a whole value still sends it whole ([decision](../decisions.md#live-state-crosses-as-what-changed)).
- **No flow control.** Nothing counts or acknowledges frames. Replaced, and removed: main telling the quark's process how many frames it had handed on, ending a watch once `WATCH_FRAMES` waited. Cost: while Matter's page stops reading, its frames wait in memory, unbounded ([decision](../decisions.md#calls-ride-effect-rpc-live-changes-ride-events)).

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| The quark stops, crashes or starts again | Its windows say it is starting or failed, then draw afresh | Ends the old run's watches. The new run's windows watch anew from frame 0. |
| A stored state's save fails | The write's caller gets `STATE_WRITE_FAILED` (`StateWriteFailed`); so does `State.stored` where a new file's first save fails | Publishes nothing: the value stays what was last saved. |
| A stored file is from a newer version of the quark | That quark alone fails to start, told which file, both versions, that it is untouched and that updating the quark opens it (`STATE_UNREADABLE`) | Leaves the file as it is. |
| A stored file isn't UTF-8, has no `{ version, data }` envelope, or its data doesn't fit | That quark alone fails to start, told which file and that it is untouched (`STATE_UNREADABLE`) | Leaves the file as it is; the quark's log says why. |
| A stored file from an older version can't be brought to this one: its copy, its `migrate`, the schema's check of the result or the final save fails | That quark alone fails to start, told its data is untouched and where the copy is (`STATE_MIGRATION_FAILED`) | Leaves the file as it was, and the copy where it was made; the quark's log says which step failed. |
| The migrated file replaced the old one, but its folder couldn't be synced | That quark alone fails to start, told Matter couldn't confirm the update and where its data from before is (`STATE_MIGRATION_FAILED`, `replaced: true`) | Leaves the migrated file, which the next start opens, and the copy. |
| A handler writes a value the state's schema refuses, or changes a state that is null, a number or text | "Something went wrong.": its call died, and the quark's log has why | Saves and publishes nothing. |
| A view reads a state its quark doesn't have, or a setting it doesn't list | That window says it stopped working, with **Ask Matter to fix it** and no Reload window | Fails that view alone (`UNKNOWN_STATE`, `NOT_LISTED`). The quark's other watches go on |
| The quark started again while a window still bound to the run before asks for a state | The window says the quark is starting, then draws afresh | Refuses the watch (`QUARK_NOT_RUNNING`). The new run's port watches anew |
| A frame out of order or undecodable | The quark's UI "stopped updating", with **Reload**. A settings row Matter draws marks only its field | Closes that watch and loses the binding |
| Matter's page stops reading (a window's code hangs it) | Every window stops. Once input goes unanswered: "Matter isn't responding", **Wait** or **Reload and close quark windows** | Keeps no queue: unread frames wait in Electron's channel to the page. Reload ends that page's watches; another connection's go on. |
| A socket's client stops reading | Its page loses its connection | Past 64 MB unread, closes its connection (`CLIENT_STALLED`), which ends its watches. |

## A state with an input

Some state exists only while someone looks at it: a device's log, a terminal pane's output. A member declared `{ input, state, errors }` is a state with an input, which code calls a follow. Its handler answers the state and the work that feeds it (`{ state, work }`). A window reads it over the same watch as any state.

```mermaid
sequenceDiagram
    participant W as A window reading log { id }
    participant M as Matter (main)
    participant Q as The quark's process
    W->>M: watch log, with its input, under a name the window made
    Note over M: checks the input as a call's
    M->>Q: Watch, with the input
    Note over Q: first reader: the handler runs in a scope of its own; the process counts the run's 64
    Q-->>M: frame 0, then each change, as any state
    M-->>W: passed on, unread
    Note over Q: its work runs; another reader of the input shares it
    W->>M: unwatch: unmounted, another input, closed, reloaded
    M->>Q: Unwatch
    Note over Q: last reader: the scope closes, ending the work and what it acquired
```

### Its life

- **Its life is Matter's.** Its work runs from the first reader of an input until shortly after the last has gone; a view that leaves and comes back at once keeps it.
- **One per input per run**, which its readers share (`runFollows`, `src/quark-host/follows.ts`, on Effect's `RcMap`).
- **The window's atom registry is the one count of its readers**, whatever reads it (`useRead`, or Matter's own atom derived from it), and lets one go in React's scheduler after React's effects. A reading ends when its component unmounts or reads another input, its window or pane closes or reloads, the run ends, or Matter's page goes, which ends its [connection](lifecycle.md#connections-one-per-client).
- **A window's port ends its subscription at main as its last reader leaves, at once**, and a reader that comes back after that asks anew. Main takes what the page sends in the order sent, and the quark's process takes an end before what it ends, so watch, unwatch and watch again in one turn opens a fresh handler after the first has closed, never two at once.
- **What it opens ends with it.** Its scope is registered before the handler runs, so a reader who leaves while it opens interrupts the opening, and nothing it acquired outlives it.

### One owner for each input

Opening takes the input's lane, and a follow holds it until its release has finished.

| When | What happens |
| --- | --- |
| A reader comes while one is being let go | It opens it anew once it has, or after a call's 30 s fails `QUARK_TIMEOUT` and leaves that release holding the input. |
| The run ends | The run's end waits for every one. |
| A release ends | Its release is its scope's close, and how that ended goes to whoever let it go, the last reader or the run's end: a cleanup that died is a defect to them, one that died as its opening or its work was stopped too, and in the quark's log where nobody waits on it. |

### What it may do, and how its work ends

- **It is no call.** It has no `Call` (asking the person doesn't compile), no tool, no permission, and no deadline on its work. Opening has a call's 30 s. Main checks its input as a call's. A run owns 64 at most, those still letting go of what they acquired included, and its process refuses one more (`FOLLOW_LIMIT`, `runFollows`). No contract has one yet: the build refuses one in a `publicInterface`.
- **Work that ends leaves its value.** Nothing is told: its readers, and any who come before the last has gone, read that value as it was, and the next reader after them opens it anew. A feed whose work ends by mistake looks live and stands still; work that must keep its readers current never ends.
- **Only its own stop is silent.** Its own stop is its scope ending, as its last reader leaves or the run ends, with no reader left to hear it. Its readers hear anything else that ends its work: an interruption from within as `ABORTED` ("It was stopped."), a failure that comes with an interruption as that failure, a defect as an unexpected failure, in the quark's log. What dies as its work is stopped goes to whoever let it go.
- **Its failure is drawn in place.** A failure of its opening or its work, declared or not, ends its reading with it: the window reads `failed`, with the last value, and `again()` opens it anew. It never offers Reload window, and the window's port follows it apart from the panes that hold plain state (`src/renderer/window-port.ts`).

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| Its opening or its work fails with one of its errors | What the window draws for that failure, where the value was | Ends it, and what it acquired. `again()` opens it anew |
| Its opening takes more than 30 s | The window's failure for `QUARK_TIMEOUT` | Interrupts the opening |
| Its work is interrupted from within, not by its scope's end | The window's failure for `ABORTED`, with `again()` | Ends it, and what it acquired |
| Its last reader's release hasn't finished after 30 s | The window's failure for `QUARK_TIMEOUT`, with `again()` | Stops that reader waiting; the release still holds the input and its place until it finishes or the run ends |
| A run owns 64, some still letting go | The 65th reads `FOLLOW_LIMIT` | Opens nothing until one has let go |

## Reference

<details>
<summary><b>More rules a change must keep</b></summary>

- **Main keeps each watch under the asking connection's name, and passes its frames on unread to that connection alone.** Two connections may use one name. It gives the provider's process its own form of the name, scoped by the connection, apart from the names of consumers' follows (`src/quark-host/window-watches.ts`). A connection's end ends its own watches and no other's.
- **Only what is read is sent.** A state is watched from a component's first `useLive`, and the component runs once the value has arrived.
- **What crosses is JSON as it is, and a stored state is saved first.** The build refuses a state shape with an encoding, such as a `Date` (`checkStateSchema`). A stored state's writes go one at a time, each checked by its schema and written to its file before its frame is sent (`src/quark-host/quark-state.ts`).
- A watch's numbered frames are read by `frameReader` (`src/state/frames.ts`). The frame-before-answer order is built in `quark-process.ts` and checked by `tests/host-slice.test.ts`.

</details>

<details>
<summary><b>The path of a watch, hop by hop</b></summary>

| Hop | Where | What it checks or refuses |
| --- | --- | --- |
| A component reads `useLive(ref)`, whose atom is a view of the state as its [port](../glossary.md#port) follows it | `src/sdk/window/hooks.ts`; `atomOf`, `src/sdk/window/atoms.ts` | Suspends until the first value. Throws once the watch is lost |
| The window's port names the watch, holds the name, then asks main | `live` in `windowPort`, `src/renderer/window-port.ts` | One watch per state: a second reader shares it and hears its value at once |
| `matter.watch(quark, service, member, watch, run)` crosses to main, a request reached through the door's `dispatch` | `src/contract/channels.ts`; handled in `src/server/host-handlers.ts` | Its connection, let in by its ticket; then each argument's schema |
| The host's router keeps the watch under the window's name and opens it | `Router.watch`, `src/quark-host/router.ts` | A quark that isn't running (`QUARKS_STARTING`, or why it can't run). A run the quark has left (`QUARK_NOT_RUNNING`). A service the manifest doesn't declare (`UNKNOWN_STATE`). A name that is open (`WATCH_NAME_TAKEN`). No allowed action |
| The run sends `Watch` (`QuarkRpcs`) | `watch` in `src/quark-host/process-handle.ts`; `rpc.ts` | `QUARK_NOT_RUNNING` for a process gone or not yet started |
| The process sends frame 0, then a frame per commit: each a numbered `LiveFrame` (`src/sdk/live-frame.ts`) | `watchState`, `src/quark-host/quark-process.ts` | `UNKNOWN_STATE` for a member that isn't a state |
| Back: each frame crosses as a `frame` event on the channel's event lane | `FrameEvent`, `isFrameEvent`, `rpc.ts` | Main checks only its shape (a name, a whole-number `seq`, a value or operations), never what it holds |
| The router tells it, in the turn it arrives, to whoever hears `QuarkStates.frames` | `Router.watch`; `src/quark-host/quark-states.ts` | A frame of a closed watch is dropped |
| Main pushes it to the page as `matter.subscribeServices`, on the window's connection | `src/server/window-pushes.ts`; `src/door/socket.ts` | Sends nothing once the page's socket has closed |
| The port reads it into the value | `frameReader`, `src/state/frames.ts` | A frame out of order or undecodable closes that watch and loses the binding |

Closing goes the same way: `matter.unwatch(quark, watch)`, also through `dispatch`, reaches `Router.unwatch`, which never waits on the quark. `Unwatch` is its own envelope, and nothing relies on RPC's interrupt. The port ends a watch at main as its last reader leaves, without waiting for main's answer: the door's socket starts each handler in the order the page sent them (`src/door/socket.ts`), and the host registers a watch's name as it takes it (`window-watches.ts`), so an end never arrives before what it ends (`window-port.ts`; `tests/host-slice.test.ts` holds the order on a real host and process).

- A component waits for frame 0, so no view draws a stand-in that may be wrong.
- A value JSON can't hold (a non-finite number, a cycle, a class's instance) throws where it is written: at the assignment inside a change, or as a whole value is set.
- An `undefined` property is left out instead.
- A stored state's write runs to its end once begun, even when its caller stopped waiting, and a failed save drops the change (`src/quark-host/quark-state.ts`).
- A save writes a hidden copy beside the state's file, syncs it and renames it over the file (`writeWhole`, `src/sdk/files.ts`), so a process that dies mid-write leaves the last saved value, and may leave that copy (`.<file>.<pid>.<id>`), which nothing removes, as built.
- A stored file is `{ "version": n, "data": ... }`. One from an older version is copied whole, never over another copy (`keepCopy`, `src/quark-host/state-copy.ts`), then migrated and checked, and only then replaces the file (`src/quark-host/quark-state.ts`). Being uninterruptible keeps a fiber's interruption from stopping it half-way, and nothing more. What keeps the data through a kill or a power cut is the order on the disk: the copy is written under a hidden name, synced and linked to its own, and its folder synced, before the migrated file is written, synced and renamed over the old one, and the folder synced again. An ordinary save asks the system to flush its new file to the drive before the rename (on macOS through the drive's cache; where a file system refuses that, the weaker sync it offers), and doesn't sync the folder: a power cut can undo the rename, bringing back the earlier whole file or leaving a first save absent, never a partial file. It costs a few milliseconds a save. A failed folder sync after a migration's rename fails the start with `replaced: true`, whose words say the update couldn't be confirmed and where the data from before is; the next start opens the file.
- A change that changed nothing sends no frame.

A consumer quark follows a provider's state through main with `Follow`, and its frames come on the consumer's own event lane (`process-natives.ts`; [Quarks that use each other, and gluons](dependencies-and-gluons.md)).

</details>

<details>
<summary><b>How long a watch lives</b></summary>

- **One watch per state member per port** (`windowPort`, `window-port.ts`). Every component under that port that reads the state shares it, whatever it [picks](../glossary.md#pick), and one that reads it later hears the value during the call.
- A pane is a `QuarkScope` (`src/renderer/quark-runtime.tsx`), counted in its commit. With no pane mounted, a watch ends as its last listener leaves.
- **A waiting component's hooks are dropped by React,** so the hook waits on the port's `changed()` (`hooks.ts`), which listens to nothing, and the port has the value for whoever reads next.
- **The SDK's atom is a view** (`followedAtom`, `atoms.ts`): it returns what the port said during its read, so a retried render finds the value. Each port has one atom registry (`registryOf`).
- **It also ends** when its port is disposed (Reload, a new run, the UI unloading), when Matter's page goes (its [connection](lifecycle.md#connections-one-per-client) ends, and its watches with it), and when the quark's process ends (`process-handle.ts`).

</details>

<details>
<summary><b>What a lost watch cuts</b></summary>

A quark's run has one port on Matter's page, and a new one at each Reload. Its windows, its own settings pages, the settings rows Matter draws for it, its cards, the gluons it draws and its Controller all use it (`QuarkScope`, `src/renderer/quark-runtime.tsx`). A quark with no UI that declares settings rows is bound all the same, on an empty UI (`NO_UI`), so its run has its one port too.

When a frame doesn't read, the port closes that watch and reports the loss. A watch that main or the quark ends reports it too. Every part of the quark's UI then shows "*title* stopped updating" with Reload (`showing`, `quark-runtime.tsx`). The loss closes none of the port's other watches itself: they end as the quark's panes give way to that notice, and Reload disposes the port and binds a new one (`bind`).

The settings rows Matter draws for a quark read and write through that port (`useQuarkSettings`, `src/renderer/settings/QuarkSettings.tsx`). A loss there shows on the row and is the binding's loss, which offers Reload; a restart or a Reload binds the rows anew with the windows, and while the quark starts again they say it isn't running.

</details>

<details>
<summary><b>The delta engine</b></summary>

`src/state/delta/` (part of it adapted, listed in `THIRD-PARTY-NOTICES.md`) tracks live state for `src/quark-host/quark-state.ts`:

- it records one change (`record.ts`): the quark's function edits a draft of the value, and what it did is the next value and the operations that make it, which a stored state takes and publishes only once saved;
- a draft copies only the containers it edits, holds a copy of whatever is placed in it, and refuses every use once the change ends;
- a change is sent as its edits: one splice for each spot of a list, its new order, the text added at a field's end or cut from its front. More than 4,096 under one container send that container whole, and so does a field no path may name (`__proto__`, `constructor`, `prototype`);
- it applies them immutably in the window (`applyImmutable`): a row a change didn't touch stays the same object, so a component that reads one row can skip redrawing when another changed.

</details>

<details>
<summary><b>In a quark's code</b></summary>

The backend makes a state and serves it as a member of a service: `State.memory(ref, initial)` for one that starts over with each run, `State.stored` for one kept in a file. A window reads it with `useLive(ref)` and changes it by calling a method (`useCall`). `templates/examples/views/` is the smallest working example, and the [quark contract](../quark-contract.md) has the rules.

</details>

<details>
<summary><b>What it measured</b></summary>

Medians, in ms, one window watching:

| Items | Write | In the quark | Sent per write | In main | In the window |
| --- | --- | --- | --- | --- | --- |
| 1,000 | change one field | 1.05 → 0.024 | 107.6 kB → 153 B | 0.356 → 0.003 | 1.04 → 0.088 |
| 10,000 | change one field | 10.7 → 0.023 | 1.09 MB → 154 B | 3.56 → 0.003 | 11.8 → 0.767 |
| 10,000 | append | 10.6 → 0.115 | 1.09 MB → 279 B | 3.59 → 0.008 | 12.5 → 0.883 |
| 10,000 | replace the whole value | 16.9 → 5.92 | 1.09 MB → 1.09 MB | 3.56 → 3.45 | 11.8 → 11.1 |

</details>
