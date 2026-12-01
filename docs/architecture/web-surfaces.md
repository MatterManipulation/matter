# Web surfaces

A [quark](../glossary.md#quark) can show real web pages in its windows: a browser quark's tabs are one each. The quark decides everything a browser decides. Matter holds the page, keeps it from reaching Matter, and sends it only what the quark is allowed to send.

A page moves from one window to another without loading again: what the person typed, where they scrolled and what it was playing stay. The window it left says "Shown in Code", with **Show here** to bring it back. In a browser on another device, which draws no web page, its place says "Web pages show only in Matter's window on the computer." (`WEB_PAGES_NOWHERE`, `src/renderer/on-the-computer.tsx`), and so does an agent's page in a conversation.

A page at another computer's `localhost` (a dev server an agent started there) can show in Matter's window where the person sits: a quark's window draws `LoopbackView`, which shows that computer's page, labelled "studio's localhost:5173", in a session of its own, carried through that computer's door ([What is trusted](trust.md)). It is the person's own document at that address, never the tab an agent drives there, and no agent drives or reads it. A phone draws none: the quark's own card stays.

```mermaid
flowchart TB
    subgraph qp["The quark's process"]
        Q["The quark's backend<br/>consent, drivers, downloads"]
    end
    subgraph mn["Matter, in main"]
        R["The server's side<br/>WebRoutes, by the run's ID"]
        WS["The shell: WebPages<br/>schemes, sandbox, revision"]
    end
    subgraph pg["Matter's page"]
        V["The quark's window"]
        G["The page, a webview guest"]
    end
    Q -->|"Web requests and<br/>DevTools commands"| R
    R -->|"WebDesk calls, as data"| WS
    WS -->|"what happened, as data"| R
    R -->|"WebEvent"| Q
    V -->|"asks for the page<br/>with a WebSurface"| G
    WS -->|"admits by handle,<br/>drives, guards"| G
```

Main applies the quark's choices under a ceiling no quark can lift. The surfaces are the shell's, Electron's side of main; the server's side reaches them only by calls of plain data on the desk's connection (`WebDesk`, `src/server/desks.ts`, whose calls are the desk's table's, `DESK.calls.web` with their values in `src/contract/desk-web.ts`) and hears back only data, told over the same connection (`WebDeskSaid`, `src/shell/web-desk.ts`). What a surface's event and a window push's arguments carry has no schema: the shell's word is taken for it, as for a push to the page.

## Rules

### What a page may reach

- **A quark reaches only its own surfaces**, by the handle main minted, and only from the [installation](../glossary.md#installation) that made it (`WebPages`, `src/shell/web-surfaces.ts`).
- **Every page runs sandboxed in its profile's own session**, with no Node, preload, bridge or `<webview>` of its own, whatever its window asked for (`surfacePreferences`, `src/shell/web-rules.ts`).
- **A page loads http and https.** It starts on `about:blank`, which a popup may load too. Its inner frames may also load `about:blank`, `about:srcdoc`, `data:` and `blob:`. Another app's link (`mailto:`, `tel:`, the schemes `APP_SCHEMES` lists) opens only on the quark's yes, and every other scheme is refused (`destinationOf`).
- **A DevTools command reaches only the page's own domains and web schemes** (`commandRefusal`).
- **The person's input takes the page over.** It moves the surface's revision on, so a command the quark sent for the earlier one isn't sent.
- **The quark answers a page's asks for camera, microphone, location, clipboard and pointer lock.** Main refuses every other permission, fullscreen, notifications and screen capture among them (`permissionVerdict`).
- **A command's keys never run a Matter shortcut**, and what Matter's page tells main about pages gives no quark more reach: `shown` moves no revision and reaches no guest.

### Placement, reach and focus

Where a page shows is Matter's page's to decide. A `WebSurface` is a place for the page, not the page:

```mermaid
flowchart LR
    subgraph win["A quark's windows"]
        A["A place"]
        B["A place"]
    end
    subgraph pg2["Matter's page"]
        E["The engine<br/>one webview per handle"]
        P["Placement<br/>the frame's geometry"]
    end
    M["Main"]
    A -->|"asks"| E
    B -->|"asks"| E
    E -->|"here, or<br/>Shown in…"| A
    E --> P
    P -->|"draws the page over<br/>the place that asked last"| B
    E -->|"shown"| M
    M -->|"a Matter shortcut<br/>pressed in the page"| E
```

Each window stacks as one band, the window the person is in on top:

```mermaid
flowchart TB
    N["The next window's band"]
    O["Its dialogs and resize handles"]
    W["Its web pages"]
    G2["Its glass"]
    N --- O --- W --- G2
```

- **One live page per surface at a time.** Only the engine makes a surface's `<webview>` (`makePage`, `src/renderer/page-frame.ts`), one for a handle until its guest ends, and main admits one guest per surface.
- **A page lives until main ends its guest.** Places only say where it shows. A place that goes takes nothing with it.
- **The place that asked last shows the page.** When it goes, the one that asked before shows it. A place that keeps it out of sight never takes it from one that shows it (`drawnAt`, `src/renderer/web-asks.ts`).
- **A page no place draws rests**: attached, its scripts running, drawing nothing, out of reach of the pointer, the keys and a screen reader. A place with `outOfSight` keeps it drawn, fully transparent, with the same reach.
- **A page whose showing place is put away is drawn where a place keeps it out of sight.** While the window showing it is minimized, behind another's tab or under a window maximized over it, the last place with `outOfSight` on screen draws it, so a holder's preview can picture it; the showing place keeps the page (`drawnAt`, `src/renderer/web-asks.ts`).
- **A window in front covers a page behind it**, and a window's own dialogs cover its page, by stacking alone (`windowBands`, `src/renderer/window-bands.ts`).
- **A page is cut as its place is**: by an ancestor's overflow, or by its `clip-path` of `inset()`. That is how a `SidebarLayout` panel lying over the main area stays over a page there (`clipsOf`, `src/renderer/web-clip.ts`).
- **A page is in reach only while its place is.** Under an inert or hidden ancestor, as a window's body is under its dialog, a layout's main area under a panel and a minimized window's content, the pointer, the keys and a screen reader pass the page by, with what its place draws over it (`reach`, `src/renderer/web-pages-engine.ts`).
- **A page belongs to the place showing it**, though it is drawn outside every window: the slot owns the page's frame (`aria-owns`), as a window's glass owns the layer over its pages. A screen reader finds the page, and the window's dialogs, inside the window, and so does an agent's read of the window (`windowOutline`, `src/sdk/window-outline.ts`).
- **One module writes a page's geometry, and runs nothing at rest** (`pagePlacement`, `src/renderer/page-placement.ts`). A page follows its window in the same frame, and a move inside the window a frame later.
- **A page keeps the focus only while it is in reach and uncovered** (`pageFocus`, `src/renderer/page-focus.ts`). Otherwise the focus goes back where the person was before they went into the page, raising no window (a moment with nothing focused, as Electron's own focus traffic between the window and the guest makes after a press, doesn't count as leaving the page); if that went with the place, as a pane's own bar does, to that place's window. It goes back when the page takes it, and when a page holding it is covered, put out of sight, put out of reach, left with no place or moved to another place, as when a holder drops its pane, or its window is put away (minimized, or behind another's tab).

### Another computer's `localhost`

```mermaid
flowchart LR
    V["LoopbackView<br/>in Matter's window"]
    S["Its session<br/>loopback:&lt;computer&gt;"]
    L["The server's listener<br/>127.0.0.1, Matter's credential"]
    D["That computer's door<br/>GET /computer/loopback"]
    P["Its dev server<br/>127.0.0.1 or ::1"]
    V --> S -->|"only addresses written<br/>as loopback"| L -->|"the port, as asked does"| D --> P
```

- **One session per computer, in memory**, apart from every profile and from Matter's page (`loopbackPartition`, `src/sdk/loopback.ts`). Main admits a view's `<webview>` only while the server routes that computer's session, only to an address written as loopback, and with a web surface's preferences whatever it asked for (`LoopbackViews.admit`, `src/shell/loopback-views.ts`).
- **What isn't written as loopback never reaches the listener**, and the listener sends nothing direct: a public name that resolves to 127.0.0.1 goes from this computer, as any page's would. An unspecified address (`0.0.0.0`, `[::]`), which a dev server prints, is read as `localhost` before any check, the first address, a later one and a WebSocket's alike (`specified`, `src/sdk/loopback.ts`).
- **The listener lives while a view shows.** The first view of a computer starts it and routes that computer's session through it; the last one to go ends it and what it carries (`LoopbackProxy`, `src/server/loopback-proxy.ts`).
- **A window reaches one port of its quark's there without a view.** `useLoopbackPort` gives it an address of 127.0.0.1 here, where the server holds a listener of its own for that computer and that port while the window shows it and the quark's run there offers it (`Loopback.offer`): no credential, each connection one carrier, ended with it (`LoopbackPorts`, `src/server/loopback-ports.ts`; [What is trusted](trust.md) has each way it ends, and that the server there authenticates each connection itself). It is for what Matter's page draws itself from a quark's server, as Devices' live screen; a page of a dev server keeps its own address, so it takes a view.
- **A view's page stays at loopback.** A document goes top-level in its session only at an address written as loopback, whoever starts it: the page, a redirect, or Matter's page setting the `<webview>`'s address; the view says "Only studio's localhost opens here." It gets no permission, popup or download. A blank document the page opens itself never asks main, and loads nothing.

## Why it is shaped this way

- **A browser is a quark, and its pages are guests Matter holds apart.** Cost: Electron discourages `<webview>`, so main admits each one itself ([decision](../decisions.md#a-web-page-is-a-guest-matter-holds-apart)).
- **Main is a thin host.** Cost: each browser quark writes its own ([decision](../decisions.md#main-is-a-thin-host-for-web-surfaces-and-every-browser-policy-is-the-quarks)).
- **The `<webview>` never moves in the document.** Electron ends a guest whose element leaves the document, so a moved element reloads its page. Turned down: a `<webview>` inside each `WebSurface`, kept mounted in one place, and hidden slots to keep pages alive. Cost: every built quark that draws one is built again ([decision](../decisions.md#a-web-page-lives-as-long-as-its-handle-and-moves-between-places-without-reloading)).
- **A page stacks just above its own window.** Cost: what a window draws beside its page is under it, so it is drawn as the surface's children ([decision](../decisions.md#a-page-stacks-just-above-its-own-window)).
- **A panel lying over a page cuts the page.** Cost: only an `inset()` cuts a page, square at its corners ([decision](../decisions.md#a-panel-lying-over-a-web-page-cuts-the-page)).
- **A place owns its page.** Turned down: each reader asking the engine. Cost: a quark must not set `aria-owns` on a surface itself ([decision](../decisions.md#a-place-owns-its-web-page-and-a-window-its-dialogs)).
- **A window's dialogs stay inside the window's element.** Cost: a window's motion animates two boxes (`animateWindow`) ([decision](../decisions.md#a-windows-dialogs-stay-inside-the-windows-element)).
- **The engine is the shell's**, behind a context in `@matter/ui`. Turned down: the engine in each quark's bundle, where a fix waited on every quark's rebuild. Cost: the context is a contract between kit versions.
- **A page no place draws rests off screen.** Cost: a resting page can't be pictured, so a page an agent works in out of sight needs `outOfSight` ([decision](../decisions.md#a-page-no-place-shows-rests-and-a-place-can-keep-one-drawn-out-of-sight)).
- **Tab reaches a page through its slot.** Cost: Tab lands in the page where its focus last was, or on the page as a whole ([decision](../decisions.md#tab-reaches-a-web-page-through-its-slot)).
- **The server reaches the surfaces only through data, and says when a run's end closes them.** Cost: each run has an ID the server mints, which the shell keeps until told it's gone ([decision](../decisions.md#web-surfaces-and-agents-pages-sit-behind-one-port-of-data-and-their-owner-says-when-they-end)).
- **Another computer's `localhost` is carried, by a proxy only Matter's view can use.** Turned down: T3 Code's unauthenticated SOCKS listener, the page at the door's own origin, and a stream of the other computer's tab. Cost: the person's view and an agent's tab there are two documents ([decision](../decisions.md#another-computers-localhost-shows-here-carried-through-the-door-by-a-proxy-only-matters-view-can-use)).
- **Matter's shortcuts work inside a page, except Find.** Cost: while Search Matter is bound to it, a site's own Cmd/Ctrl+K doesn't open there ([decision](../decisions.md#matters-shortcuts-work-inside-a-web-page-except-find)).

## How it fails

Main's refusals reach the quark as `WEB_FAILED` (`WebFailed`): main's code as its `reason`, main's words as its `description` (`src/quark-host/quark-web.ts`).

| What goes wrong | What the quark gets | What Matter does |
| --- | --- | --- |
| The person acted, or the page changed, since the quark looked | Reason `WEB_STALE_REVISION` | Doesn't send the command. `Web.surfaces` has the new revision. |
| A command outside the page's own domains | Reason `WEB_COMMAND_REFUSED` | Doesn't send it. |
| DevTools itself refuses a command it was sent (a node that is gone, a context a navigation destroyed) | Reason `WEB_COMMAND_FAILED` | Nothing more: the page is as it was. |
| No place has drawn the surface yet, or its guest ended | Reason `WEB_NOT_SHOWN` | Doesn't send it. |
| Main couldn't reach a page's guest and let it go | State with `crashed: "unreachable"` | Tells every place the page ended. A place still drawn asks again when drawn under a new `key`. |
| Main refuses a place's guest, as for a handle already closed | Nothing | Draws nothing there, and drops the page with its last place. |
| The page asks for something and the quark doesn't answer | A `request-ended` event | Refuses it to the page after 2 minutes (`WEB_LIMITS.requestMs`). |
| A profile's clearing failed | Reason `WEB_CLEAR_FAILED`, from that clearing and from every `create` in the profile after it | Keeps the profile shut until a clearing works, or the quark's process ends. |
| A capture while the window isn't drawn, as when other apps cover it, or of a page that rests | Reason `WEB_CAPTURE_TIMEOUT`, after 5 s (`WEB_LIMITS.captureMs`) | Nothing more. |
| A capture Electron refuses, as after its page's session changed | Reason `WEB_CAPTURE_TIMEOUT`, at once (`web-capture.ts`) | Nothing more. |
| A view of a computer not added here, or turned off, or whose listener can't start | Nothing | The view says why (`LOOPBACK_UNREACHABLE`, `LOOPBACK_NO_PORT`). |
| The page can't load: nothing listens at that port there, the port is one of Matter's own there, that computer holds too many connections from here, or it can't be reached | Nothing | The listener gives a top-level page no answer, so it fails to load, and the view says why in its place by that computer's name and the address, with Try again (`LOOPBACK_NOTHING_ANSWERS`, `LOOPBACK_REFUSED`, `LOOPBACK_BUSY`, `LOOPBACK_AWAY`). Where that computer answers there and the page still didn't load (its certificate refused, say), the view says so with Chromium's word for it (`LOOPBACK_PAGE_FAILED`). A page's own request that fails is answered 502, the page's own business. |
| A port carried for a window can't open, or ends by itself: that computer turned off here or away, the port offered no more or nothing listening there, a listener that can't start here, or the page's 16 in use | `useLoopbackPort` answers `failed`, with why and `again` | Closes its listener, ending every connection (`LOOPBACK_UNREACHABLE`, `LOOPBACK_AWAY`, `LOOPBACK_STOPPED`; as it opens alone, `LOOPBACK_NO_PORT`, `LOOPBACK_TOO_MANY` and `LOOPBACK_BUSY`: past that computer's 64 later, that one connection closes). |

Profile clearing sequences its five Electron calls in Effect, in the same order.

The app protocol runs each request once in the window owner’s runtime. Disk ranges and recording-file writes sequence their native calls in Effect. Browser capture and MediaRecorder callbacks stay in the recorder document.

Stopping a recording releases its tracks and timer even when its blob cannot be read. That read failure settles the recording with the existing encoder failure, so Stop finishes rather than waiting on a result that can no longer arrive.

## Reference

<details>
<summary><b>A surface's life</b></summary>

- `Web.create` (`src/sdk/backend/services.ts`) acquires a surface in the quark's Effect scope, in one of its profiles, and the surface closes as that scope ends.
- When Matter stops the quark, main releases its pages. A finalizer's close or recording discard refused with `QUARK_STOPPING` then stays quiet; another failure to release one stays in the quark's log (`quark-web.ts`).
- A window asks for it with `WebSurface` (`src/sdk/web-surface.tsx`). Matter's page makes its one `<webview>`, whose placeholder partition names the handle (`webSurfacePartition`, `src/sdk/web.ts`).
- Main has one admission for every `<webview>` of Matter's page (`src/shell/matter-window.ts`): a placeholder partition goes to `WebPages.admit`, a computer's `loopback:` partition to `LoopbackViews.admit`, anything else to `Pages.admit` ([The endpoint](endpoint.md)), and one neither admits doesn't attach.
- A surface's guest is the next web contents Electron makes after its admission, which it makes synchronously, so a guest never lands on another surface.
- A profile's session lives on disk apart from every other quark's and Matter's (`partitionOf`). Every profile is persistent.

</details>

<details>
<summary><b>Where a page shows</b></summary>

- A place asks through `WebPagesContext` in `@matter/ui/host`, the one module the shell and every quark window share (`src/ui/web-pages.ts`). The engine (`src/renderer/web-pages-engine.ts`) keeps the places asking for each page in the order they last asked.
- Each place is told what it holds: the page (and where to draw its children over it), where the page shows instead, in the host's own window titles, or that its guest ended.
- `WebSurfaceState.shown` says whether a place asks, seen or out of sight. Matter's page tells main once what changed together has, so a page that moves between places in one commit was shown throughout.
- The cover over a page an agent works in is the engine's. The person's press, wheel or key on it reaches main as theirs.

</details>

<details>
<summary><b>How a page is placed</b></summary>

Placement hears four things and polls nothing: the host's layout, in the commit that changes it; the size of the slot and of its clipping ancestors (ResizeObserver); a scroll around the slot; and the slot's position, by an IntersectionObserver cut to its box (`src/renderer/observe-page-move.ts`, from Floating UI's `observeMove`, without its timer).

While an animation that ends runs on the slot or an ancestor, placement follows each frame. A window's own motions, back from the tray and arriving, it waits out by name: a page can't be scaled or faded along.

Clipping (`src/renderer/web-clip.ts`) includes the window's rounded corners. A cut that changes with no resize is heard by the same IntersectionObserver, as the share of the slot in view changes.

Limits:

- A slot its quark's script moves, or a page in a box that scrolls, trails by a frame.
- A slot larger than what clips it on both sides of an axis can shift without being heard until the next resize, scroll or layout.
- An animation that never ends and moves a slot by a transform is not followed.
- A place hidden or shown by `visibility` or `opacity` alone, with no change of size or position, is heard at the next resize, scroll or layout.
- A move of less than a pixel can go unheard, and a clipping corner's radius is read as a circle's.
- A page drawn inside a window's dialog is under the dialog.
- An ancestor's `clip-path` of any other shape cuts no page, and an inset's rounding isn't followed.
- A place goes out of reach only by an ancestor's `inert` or `hidden`: `aria-hidden`, `pointer-events` or a style that hides an ancestor leave its page in reach, though one that isn't drawn is parked.
- That a screen reader reads a page inside its window is checked in Chromium's accessibility tree, on Linux, not with a screen reader.

</details>

<details>
<summary><b>Focus, Tab and keys</b></summary>

- A page out of reach is `inert`, said by the engine at every reading of its reach and as any `inert` or `hidden` in the document changes (one MutationObserver). `WebPagesHost.focused` says where the focus is in a window's own terms while it is in a page: the slot showing it. `SidebarLayout` reads it, so a panel that comes to lie over a page takes the focus from it.
- The engine checks a page's reach, and its hold on the focus, when its places or their options change and at each layout of the host, which is what says a window was put away. A place is drawn by the rule its page is parked by (`isDrawn`, `src/renderer/page-placement.ts`).
- A page that takes the focus by itself raises its window. One that may not keep it gives it back where the person was; main says the same once the person types where Matter's page heard nothing. A press on a page's cover raises its window like a press anywhere in it.
- The showing slot is the page's stop in Tab's order, once the page has a guest, and passes the focus on. The page takes it where its own focus last was: on the control the person left by a click, or on the page as a whole when they left by Tab or were never in it. Tab past either end of the page lands on an edge beside the guest, which hands it to the stop beside the slot.
- What a place draws over its page comes after the page in Tab's order and before it going back: a stop between the guest and those children passes the focus on either way (`turn`, `src/renderer/page-focus.ts`).
- A page that shows at another place than the one the person entered it at, as when its showing place goes, gives the focus up: it would take their keys to a window nobody brought forward. The engine settles where each page is drawn, its reach and its focus once per commit, in a microtask, after React has put the focus back where a removed place moved it.
- Electron's own focus traffic between the window and a guest goes on for a few milliseconds after a press into the page: a place that goes within it can see the page take the focus again where it then shows.
- `WebSurfaceRef.focus()` holds a page before focusing it, so it raises no window. Native entry may blur Matter's window without an event on the webview tag; the active guest then goes through the same focus rule. The shell distinguishes guest entry from focus in content drawn over it, which can come from code at mount. An explicit page command's press counts as use.
- The registry gives main the shortcuts that work while typing, all but Find, as Matter writes them. Those are Matter's own and the commands of the quark in front that run while typing. Main takes them from a page's keys after its quark's `shortcuts` directive (`matterPress`, `src/shell/web-rules.ts`), and Matter's page runs the press through the registry's one resolver. Electron doesn't say whether AltGr is held, so off a Mac, Ctrl with Alt and a key that types a symbol is taken for AltGr's character.

</details>

<details>
<summary><b>What main holds for each surface</b></summary>

`WebPages` (`src/shell/web-surfaces.ts`) holds each surface's profile session, its `<webview>` guest (`web-guest.ts`, guarded by `web-guard.ts`), its DevTools session (`attachPage`, `web-page.ts`), what its page asks for until the quark answers (`web-requests.ts`), its staged downloads (`web-downloads.ts`) and its popup windows.

- **A quark's run opens at its first request and is ended by the server** (`WebDesk.request` carries the run's ID, which the server mints, and its quark; `gone`), and the shell keeps the run's scope until it is told the run is gone: a quark that starts before the desk connects loses nothing. Its surfaces say their events for that ID, in the turn they happen (`WebDeskSaid`), and the server's side hands each to the run's process while it routes it (`WebRoutes`, `src/server/web-routes.ts`). Each surface is a scope inside the run's, and its guest a scope inside the surface: the run's end closes the guest, its popups and downloads, ends what its page asked, and its last events (`closed`, `stopping`) are heard before the route goes, nothing after. A request for a handle its run doesn't own finds no surface (`WEB_SURFACE_GONE`).
- **Its DevTools session is attached in the guest's scope** and detached as the guest goes or the surface closes; what it hears starts work only through the service's runner in its own scope.
- **Time is the Clock:** a page's request ends at its 2 minutes and a capture at its bound on Matter's clock, not on a timer per request.
- **A recording is a scope inside its guest's** (`web-recording.ts`): a hidden recorder window in the recorders' one session (`recorder.ts`, which a recording of one of Matter's windows uses too) asks for a capture, and main grants it only its page's frame, video alone, once (`setDisplayMediaRequestHandler`); it encodes VP8 WebM in that window (`web-recorder.ts`), bounded in time and bytes, and main writes the file. The page closing, its guest going, a new document in it or its process ending closes the scope and removes the file unless its quark took it with `stop`. The person sees "Recording" on the page: Matter's own badge in the page's frame (`page-frame.ts`), above what the place draws, told by `matter.web.onRecording`.
- **What Matter's window hears of a surface** (a shortcut pressed in it, its focus given back, a recording starting or stopping) the shell says as a push for the window, and the server's side sends it to the window's connection, or drops it while none is live.
- **The inspector is a scope inside its guest's** (`web-devtools.ts`): opened only for the person's own call in the quark's window, as the host stamps who is behind a call (`process-natives.ts`), and closed with its guest or page. Electron's own detached DevTools window, so no debugging port or address exists for anything to reach.
- The session handlers of a profile and Electron's `web-contents-created` stay registered for Matter's process: Electron gives no way to remove them, so they are set up once, in the service's layer (`web-session.ts`).
- A quark's run opens its pages through the host's port as it starts (`WebPages.open`, `src/quark-host/ports.ts`, given by `webPort`), in a scope of the run's that closes as its stop begins, and with the run however it ends: that close is the server telling the shell the run is gone. A request made in a call that has ended isn't sent (`WEB_FAILED`, reason `ABORTED`, `mayHaveRun: false`; `web` in `src/quark-host/process-natives.ts`). A command, once sent, goes to its end and answers what it did, whenever its call ends; anything else still on its way when its call ends is stopped (`process-natives.ts`): a page still waiting for its profile isn't made, and its answer says it may have been, never that nothing ran.

A quark holds 64 surfaces and 32 profiles at most, and a page 8 requests waiting (`WEB_LIMITS`, `src/sdk/web.ts`). A page is counted and made with nothing awaited between, so pages asked for at once stop at the limit.

A profile is shut while it clears too, whether or not a page of its was open (`Shut`, the scope its process opened its surfaces in). Making a page waits out a clearing; asked to clear again meanwhile, the quark gets the same clearing. Downloads are staged in the quark's data folder under `web-downloads/<id>/`, under a name of Matter's own (`STAGED_NAME`). The file's name is the quark's to choose.

</details>

<details>
<summary><b>The channel between the quark and main</b></summary>

- A quark's requests cross on its own channel as `Web` (`src/quark-host/rpc.ts`), parsed by `webRequestSchema` (`src/sdk/web-schema.ts`) in main, with the call they were made in. That call's end cancels them, and `WebCancel` aborts main's request.
- Events come back as `WebEvent`, which feeds the quark's shared snapshot and its bounded event stream (`src/quark-host/quark-web.ts`).

</details>

<details>
<summary><b>Commands and the revision</b></summary>

A command is checked against the page's own DevTools domains and web schemes (`commandRefusal`, `web-rules.ts`). It may not name a target, session or browser context, set where downloads go, close or crash the page, or load anything but http, https or `about:blank`. `Page.reload` would end the guest, so reloading is Electron's own command.

The revision moves on with each guest, document, crash and input of the person's. Main sends a command only in the revision the quark expects, with nothing awaited between the check and the send, and once sent it goes to its end (`dispatch`, `src/shell/web-surfaces.ts`).

Main tells the person's input from its own by Chromium's mark on the input DevTools sends (`kFromDebugger`). Keys Matter types itself count as its own too (`WebPage.sends`). A mouse press, which Electron reports unmarked, is Matter's when its button and click count match a press command still in flight, matched once and by nothing else, its place included (`claimsPress`). Any other input is the person's.

</details>

<details>
<summary><b>What the page does on its own</b></summary>

Electron needs some answers at once: navigations, redirects, new windows, permission checks. Main applies the quark's directives to them (`WebDirectives`) under its ceiling of schemes and sandboxing.

- A permission, a sign-in or another app's link waits for the quark's answer (`webAnswerSchema`), bound to the surface's document and 2 minutes, and ends when the page navigates or closes.
- The alert, confirm and prompt of the page a surface shows are the quark's to answer through DevTools (`Page.javascriptDialogOpening`), and are dismissed until the quark has turned `Page` on.
- No quark hears the dialogs of a popup window the page opens: each is dismissed, and none is Electron's own box (`withoutBoxes`, `src/shell/web-guard.ts`).

</details>
