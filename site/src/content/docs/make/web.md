---
title: Web pages
summary: Show web pages in a quark's window, where the person and agents work on them together.
---

`Web` from `@matter/sdk/backend` shows web pages in a quark's window, sandboxed, in a profile of the quark's own.

## Show a page

In the backend, make a surface, one page, in a profile. The profile's `id` is a UUID the quark keeps, and it keeps cookies and site storage until `clearProfile`.

```ts
const handle = yield* Web.create({ id: profileId, kind: "persistent" });
```

In the window, give it a place:

```tsx
<WebSurface handle={handle} label={title} onShown={setHere} ref={page}>
  {finding && <FindBar />}
</WebSurface>
```

- Make a lasting surface in `start`. One made in a call closes when the call ends.
- A new surface is blank. It takes commands once a window draws it, which its state says with `attached`.
- Draw the same handle wherever its page may show. Matter keeps one live page and shows it in the place that asked last, without loading it again. A place the page left says which window shows it, with **Show here**.
- Children are drawn over the page. The page is above everything else its window draws except the window's dialogs, so a menu that hangs over it is a child. A `SidebarLayout` panel lying over the page stays over it.
- The page is cut where an ancestor of its place cuts its content, by overflow or `clip-path: inset(…)`, and is out of reach while an ancestor is `inert` or `hidden`.
- `onShown` says whether this place shows the page. `page.current.focus()` gives it the person's keys.
- Matter's own shortcuts that work while typing, such as **Search Matter**, work inside a page. A key the quark takes with `configure` comes first.

### Pages out of sight

A page no place draws rests. It stays attached, its scripts run and it takes commands, but it draws nothing and can't be pictured. Its state says `shown: false`, and the quark decides whether to put it to sleep.

To keep a page working out of the person's sight, as for a tab an agent drives, give its place `outOfSight`. The page is drawn there, not seen, and takes no input:

```tsx
<WebSurface handle={handle} outOfSight />
```

## Drive it

```ts
const surface = (yield* Web.surfaces).find((each) => each.handle === handle);
if (surface?.attached) {
  yield* Web.dispatch(handle, {
    expectedRevision: surface.revision,
    command: { kind: "cdp", method: "Page.navigate", params: { url: "https://example.com" } },
  });
}
```

A command names the revision the quark last saw. If the page changed since, such as when the person clicked in it, Matter sends nothing and fails with `WebFailed`, reason `WEB_STALE_REVISION`.

| `Web.` | Does |
| --- | --- |
| `dispatch` | Sends one command: a DevTools command, `find`, `stop-find`, `zoom`, `reload` or `capture` |
| `surfaces` | Every surface's state now |
| `events` | A Stream of what happens: navigations, the person's input, popups, requests, downloads, and DevTools events |
| `configure` | Where the page may go on its own, what its popups become, and what it may use without asking |
| `answer` | Answers a page's request: the camera, an HTTP sign-in, another app for a link |
| `cancelDownload` | Stops a download |
| `clearProfile` | Clears a profile's cookies, storage and cache, closing its surfaces first. A `create` in it waits; after a clearing that failed it fails until one works, or the quark starts again |

## Decide who acts

Every browser policy is the quark's: which agents may act, when to ask, what agents read, where downloads go.

- `(yield* Call).agent?.access` is the agent's [mode](/docs/use/agent#what-it-may-do): `own`, `decides` or `asks`. An outside agent has Matter's agent's, and a mode Matter doesn't know is `asks`. An agent that works on its own never asks.
- An `input` event means the person clicked or typed in the page. The revision moves on, so an agent's command with the old one is refused.
- Matter stages each download in the data folder under `web-downloads/`. A `download` event gives its `path` once it's complete, and the quark moves it or deletes it.

## Test it

In `runQuark` no page loads: the `web` option scripts each answer, and `quark.web` records requests and sends events. `startQuark` has no `Web` ([Testing](/docs/make/testing)).
