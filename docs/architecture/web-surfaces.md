# Web surfaces

A [quark](../glossary.md#quark) can embed real web pages in its windows (such as a browser quark's tabs). Matter hosts and sandboxes each page, moves it between windows without reloading, and enforces a ceiling on what the quark can command. Through `LoopbackView`, Matter's desktop window can also show a paired computer's `localhost` dev server over that computer's door. Remote browsers and phones never draw web pages or loopback views.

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

Each window stacks as one band (`glass < web pages < dialogs and resize handles < next window`), so front windows and a window's own dialogs always cover web pages behind them:

```mermaid
flowchart TB
    N["The next window's band"]
    O["Its dialogs and resize handles"]
    W["Its web pages"]
    G2["Its glass"]
    N --- O --- W --- G2
```

## Rules

- **Hard isolation and security ceiling.** A quark accesses only surfaces minted by its own [installation](../glossary.md#installation) (limits: 64 surfaces, 32 persistent profiles, 8 pending page requests). Every `<webview>` runs sandboxed in its profile's session with no Node, preload, bridge, or nested `<webview>`, admitted centrally in `src/shell/matter-window.ts` alongside loopback views and agent pages ([The endpoint](endpoint.md)). Top-level navigation allows only `http:`, `https:`, and `about:blank` (inner frames also allow `about:srcdoc`, `data:`, `blob:`; `APP_SCHEMES` require quark consent). DevTools commands stay within page domains and web schemes (no target/session switching, download path changes, or `Page.reload`); main denies all permissions except camera, microphone, location, clipboard, and pointer lock.
- **Human input takes over via revision.** Every guest change, navigation, crash, or human input (distinguished from DevTools/Matter input via `kFromDebugger` and in-flight press matching) advances the surface's revision. Main checks the expected revision synchronously before sending any command and refuses stale ones; command keys never trigger Matter shortcuts.
- **The `<webview>` never moves in the DOM.** Electron destroys a guest if its element detaches, so one shell-owned engine (`WebPagesContext` in `@matter/ui/host`) keeps one `<webview>` per handle outside every window and positions it over whichever `WebSurface` slot asked last. Removing a slot never ends the page; an unshown page rests off-screen (or paints transparently if an `outOfSight` slot holds it for capture/preview).
- **Geometry, clipping, reach, and focus follow the slot.** `pagePlacement` updates geometry from layout, `ResizeObserver`, scroll, and `IntersectionObserver` without polling. Slots clip pages via ancestor overflow and `inset()` `clip-path`, mark them `inert` whenever an ancestor is `inert` or `hidden`, own them via `aria-owns` (for screen readers and `windowOutline`), and return focus whenever a focused page is covered, moved to another slot, or made unreachable.
- **Run-scoped ownership over plain data.** The server reaches shell `WebPages` only via plain-data desk calls (`WebDesk`) keyed by minted run IDs. Ending a quark run closes its surfaces, guests, popups, staged downloads, and recordings; recordings encode VP8 WebM in a hidden recorder window under time/byte bounds and auto-delete unless claimed via `stop`.
- **Another computer's `localhost` stays strictly loopback.**

```mermaid
flowchart LR
    V["LoopbackView<br/>in Matter's window"]
    S["Its session<br/>loopback:&lt;computer&gt;"]
    L["The server's listener<br/>127.0.0.1, Matter's credential"]
    D["That computer's door<br/>GET /computer/loopback"]
    P["Its dev server<br/>127.0.0.1 or ::1"]
    V --> S -->|"only addresses written<br/>as loopback"| L -->|"the port, as asked does"| D --> P
```

  Each peer computer gets one in-memory `loopback:<computer>` session routed through an on-demand proxy while mounted. Only literal loopback addresses (`0.0.0.0`/`[::]` normalized to `localhost`) reach the proxy; top-level navigation cannot leave loopback, with no permissions, popups, or downloads. `useLoopbackPort` tunnels one explicitly offered quark port (`Loopback.offer`) to local `127.0.0.1` while shown ([What is trusted](trust.md)).

## How it fails

- **Stale revision (`WEB_STALE_REVISION`):** Command dropped; `Web.surfaces` carries the new revision.
- **Disallowed or failed DevTools command (`WEB_COMMAND_REFUSED`, `WEB_COMMAND_FAILED`):** Refused commands never run; page stays unchanged.
- **Unshown surface or crashed guest (`WEB_NOT_SHOWN`, `crashed: "unreachable"`):** Notifies every slot that the guest ended.
- **Unanswered page request:** Auto-refused after 2 minutes (`WEB_LIMITS.requestMs`) with `request-ended`.
- **Profile clear fails (`WEB_CLEAR_FAILED`):** Keeps the profile shut until a clear succeeds or the quark exits.
- **Capture timeout (`WEB_CAPTURE_TIMEOUT`):** Fails after 5 s on resting/occluded pages, or immediately if refused; recording blob read failures on `stop` release tracks/timers and settle with the encoder error.
- **Remote `localhost` / port tunnel failures (`LOOPBACK_*`):** View displays in-place reason; port errors close the local listener; non-loopback traffic never hits the proxy.

## Where it lives

- **Shell surfaces, rules, guest/guard, DevTools, recordings:** `src/shell/web-surfaces.ts`, `src/shell/web-rules.ts`, `src/shell/web-guest.ts`, `src/shell/web-guard.ts`, `src/shell/web-page.ts`, `src/shell/web-recording.ts`
- **Server routing, quark RPC bridge, schemas:** `src/server/web-routes.ts`, `src/server/desks.ts`, `src/quark-host/quark-web.ts`, `src/sdk/web.ts`, `src/contract/desk-web.ts`
- **Renderer engine, placement, focus, clipping, bands:** `src/renderer/web-pages-engine.ts`, `src/renderer/page-placement.ts`, `src/renderer/page-focus.ts`, `src/renderer/web-clip.ts`, `src/renderer/window-bands.ts`, `src/ui/web-pages.ts`
- **Remote `localhost` views and port tunnels:** `src/shell/loopback-views.ts`, `src/server/loopback-proxy.ts`, `src/server/loopback-ports.ts`, `src/sdk/loopback.ts`
