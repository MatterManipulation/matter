---
title: Windows and UI
summary: Build windows with Matter's components.
---

## Draw the window

Every quark [`matter-quark new`](/docs/make/first-quark#2-make-the-quark) makes comes with a complete starter window in `ui/index.tsx` and `ui/views.ts`.

`ui/views.ts` declares the window's place with `defineViews`. `ui/index.tsx` reads the live list with `useLive`, mutates it with `useCall`, puts header actions in `WindowActions`, draws the empty list with `ListState` and failures with `ProblemNotice`, and default-exports `defineUi({ views, components: { list: View } })`.

## Call the backend

| Hook | Gives |
| --- | --- |
| `useLive(Service.state, select?)` | The state now. With `select`, it redraws only when the pick changes. Until the first value, the component draws nothing. |
| `useCall(Service.method, { latest? })` | `{ run, busy, problem }`. `run(input)` never rejects: it resolves `{ ok: true, value }`, `{ ok: false, problem }`, or `{ ok: false, reason }` when it had no outcome (`"busy"`, `"interrupted"`). With `latest`, a new run takes the going one's place. |
| `useLastingCall(Service.method)` | A function, `(input) => outcome`, for the computer's quark the component is drawn for, which leaving the component doesn't end: for a save. A save made while that computer is away goes once it is back, while the page is open. Send from a queue of the quark's own, never a `Controller`. Its `outcome` is `answered`, `notRun` (it surely didn't run: show why and offer to send again) or `unknown` (it may have run: check before sending again). Name things by IDs the quark keeps. |
| `useRead(Service.method, input)` | A read that follows `input`: `idle`, `loading`, `ready` or `failed`, with `last` and `again()` |
| `useSetting(settings.name)` | `[value, set]` for a [setting](#add-settings) |
| `useCommand(commands.name, handler)` | Runs `handler` for a window [command](#add-commands-and-keys) |

One handle runs one call at a time, and leaving the component interrupts it. Keep an action that removes its row in the list, which outlasts it.

If a quark's windows lose its state, all of them stop until **Reload window** in one, or **Reload** in Matter's menu ([Live state](/docs/architecture/live-state)).

## Name its parts

`defineUi` takes a component for exactly the parts `quark.json` and `ui/views.ts` name. With one missing or extra, the UI doesn't load: the quark's page in Settings says why, and so does its window if it has one.

| Part | Named in | Is |
| --- | --- | --- |
| `views`, `components` | `ui/views.ts` | A component for each [place](#give-the-window-several-places), [tool's card](/docs/make/backend#show-a-card-in-the-conversation) and [gluon kind](/docs/make/other-quarks#offer-items-as-gluons) |
| `settingsPages` | `settingsPages` in `quark.json` | A component per [settings page](#add-settings), by its ID |
| `backgrounds` | `backgrounds` in `quark.json` | A component per [background](/docs/make/themes-backgrounds#backgrounds) |
| `Controller` | | Runs while the quark does, only in Matter's own window of its computer (never in a browser, on a phone or for another computer), for what the backend asks of a window. Keep nothing the person made in it: send that with `useLastingCall` |

A restart keeps the window open. Once the quark is back, Matter draws it afresh, and what was typed in it is gone.

## Give the window several places

A place is a view with its params, such as one entry by its ID. The `views` example's `ui/views.ts`:

```ts
export const views = defineViews({
  list: { title: "Reading list", params: Schema.Struct({}) },
  entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }) },
});
```

and its `ui/index.tsx`:

```tsx
export default defineUi({
  views,
  components: { list: List, entry: Entry },
});
```

- A new window opens at the first view, so its params are all optional.
- Each component gets its `params`. `useNavigate<typeof views>()` gives `navigate(view, params)` for its own window, and `useOpen<typeof views>()` gives `open(view, params)` for another of the quark's windows.
- `parent: "list"` gives a view a back arrow, and `useWindowName(entry?.title)` names the window after what it shows.

The backend opens a place with `Windows.open(views.entry, { id })`. More: [Views and routes](/docs/quark-contract#views-and-routes).

## Use Matter's components

`@matter/ui` follows the person's theme and density.

| Component | For |
| --- | --- |
| `Button`, `TextField`, `TextAreaField`, `MenuField`, `RangeField`, `Segmented`, `Switch` | Controls |
| `FieldRow` | A label for the field inside it |
| `ListState` | An empty or failed list |
| `ProblemNotice` | A failure, with its guidance |
| `StatusDot` | A status |
| `Working` | Work under way, the sign a conversation shows |
| `SettingsCard`, `SettingRow`, `SettingsAdvanced` | A settings page that reads as Matter's: each row its name and its control on one line |
| `ConfirmModal`, `ModalBackdrop`, `ModalPanel` | A dialog over its window, or over Matter from a `Controller` |
| `SidebarLayout` | Navigation beside the main area, and an optional inspector |
| `Icon`, `IconFrame` | Matter's named glyphs, or a frame for your own paths, on the same 24-unit grid |
| `WindowActions` | A view's acts, said once: buttons, a "…" and up to three glyphs in the header on a computer, rows of the title's sheet on a phone |
| `relativeTime(at, useNow())` | When something happened, with no timer of yours |
| `useWindowKeys(onKey)` | Keys pressed in this window, outside its fields |
| `useWindowInSight()` | Whether the person can see this window: no window in front overlapping it, not minimized or behind a tab |
| `useAsking(card)` | Says a card waits for the person's answer: a page opened full size gives way to it, and their keys go to it |
| `GluonList`, `GluonBox` | Items of other quarks it [holds](/docs/make/other-quarks#hold-gluons) |
| `AgentConversation` | A conversation with an [agent of its own](/docs/make/backend#run-agents-of-its-own) |

Use `<Icon name="search" />` for a Matter glyph, and `IconFrame` around your own paths. The frame sets a 2-unit stroke with round caps and joins. CSS sets size and colour; `label` names a glyph standing alone.

Their props are in their source, which `matter-quark link` puts in `node_modules/@matter/ui/.kit/`. The controls, `ListState` and `ProblemNotice` are in `primitives.tsx`.

## Style it

Import a CSS file from `ui/index.tsx`. The build scopes it to the quark's part of the page, which includes gluons other quarks draw in it, so style your own classes. From the `views` example's `ui/styles.css`:

```css
.reading-entry h1 {
  margin: 0;
  font-family: var(--matter-font-display);
  font-size: 20px;
}
.reading-entry p {
  margin: 0;
  color: var(--matter-text-secondary);
}
```

- A colour is a `--matter-*` [colour role](/docs/reference/colour-roles), `currentColor`, `transparent`, `inherit`, or a `color-mix()` of those. The build refuses any other, and any font of your own ([Fonts](/docs/reference/fonts)).
- Put variables of your own on the view's outermost element, never `:root`, `html` or `body`.
- Start each `@keyframes` name with the quark's ID.
- Time a transition or animation with Matter's motion: `--matter-motion-quick`, `-arrive`, `-leave` or `-move`, eased by `--matter-ease-out`, `-in` or `-move`. Reduced motion stills it.
- To draw on a canvas, `useMatterVariables()` gives the theme's colours.

Glass, and the full rules: [Styling](/docs/quark-contract#styling).

## Add settings

Declare settings in `src/service.ts` and list them in `defineQuark`'s `settings`. Matter draws them on the quark's **Settings** tab and finds them in Settings search. From the `settings` example:

```ts
export const settings = defineSettings({
  reply: Setting.text({
    title: "Reply text",
    help: "What this example service answers.",
    default: "The service answered.",
    maxLength: 500,
  }),
  key: Setting.secret({
    title: "Service key",
    help: "The key from the service dashboard.",
    key: "key",
    required: ["use-key"],
  }),
});
```

- `Setting.toggle`, `select` and `number` are the other kinds. `Setting.secret` takes a [secret](/docs/make/data#keep-secrets) no window reads back.
- The backend reads one with `yield* Settings.get(settings.reply)`, the window with `useSetting`.
- A page of your own is an entry `{ id, title }` of `settingsPages` in `quark.json`, drawn by `defineUi`'s `settingsPages` under that ID while the quark runs. Pages follow Matter's rows on the same **Settings** tab, in manifest order. The first continues the rows; later pages have their titles.

## Add commands and keys

The `shortcuts` example's `src/service.ts` declares two:

```ts
export const commands = defineCommands({
  focus: { title: "Focus the button", keys: ["Alt+F"] },
  increment: { title: "Add one", keys: ["Alt+I"], run: Counter.increment },
});
```

List them in `defineQuark`'s `commands`.

| A command with | Does | In Matter's search |
| --- | --- | --- |
| `run: Service.method` | Calls a method with no input | Yes |
| `open: { view, params }` | Opens one of its views | Yes |
| Neither | Runs what the front window gave `useCommand` | While that window is in front |

Keys work only in the front quark. The person changes them in **Settings → General → Shortcuts**.

## Files and the web

`files` in `quark.json` lists files the package carries, from its folder or `node_modules`. Code reaches one at `new URL("./files/logo.png", import.meta.url)`.

A window fetches from `https:`, `http://localhost` and `http://127.0.0.1`. Video and audio play from the quark, the disk, or a `data:` or `blob:` URL, never a remote address. Every component but a background receives `client` (`QuarkViewProps`, as in the `agents` example's `ui/index.tsx`):

| `client.` | Does |
| --- | --- |
| `fileUrl(path)` | The address of a file on the disk, to show or fetch |
| `pickFile`, `pickDirectory`, `pickSaveFile` | Asks the person for a file, a folder, or where to save |
| `pathOf(file)` | The path of a file dropped on the window |
| `openPath(path)`, `showInFolder(path)` | Opens a file in its app, or shows it in its folder |
| `openExternal(url)` | Opens a website in the person's browser. Its Promise rejects for an address that isn't `http:` or `https:`. |
| `openSettings(section?)` | Opens **Overview** without an argument, or the named page on **Settings** |
| `handToDraft({ to?, items, images? })` | Puts what the window collected into an agent's message box, for the person to send |
