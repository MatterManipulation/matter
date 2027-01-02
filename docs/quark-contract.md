# Quark contract

A quark is a small app inside Matter: a source folder with a backend, UI, themes or skills (only themes or skills runs no process). This contract says what a quark's source must do and what it can rely on. How Matter does its part is in [the architecture](architecture.md).

```mermaid
flowchart TB
  subgraph folder["The quark's folder"]
    manifest["quark.json"]
    backend["src/: the backend"]
    ui["ui/: views and cards"]
    skills["skills/"]
    public["public/: its contract"]
  end
  backend --> process["A process of its own"]
  ui --> page["Matter's window"]
  skills --> agents["Agents' sessions"]
  public --> others["Other quarks' builds"]
```

Only the backend runs in a process of its own. The UI runs inside Matter's own page, and Matter reads `quark.json` before any of the quark's code runs.

Matter may stop a quark's process while it has no window open, no call in flight, no paced check that tells someone (`Poller.every`'s `tell`) and no agent at work, and start it again when it is next needed. What `State.memory` holds goes with the process; what `State.stored` keeps stays. So a quark keeps nothing only in memory that it can't rebuild. Today Matter stops none: a backend runs from its turning on until it is turned off, changed or fails.

| Section | What it settles |
| --- | --- |
| [The package](#the-package) | `quark.json`, the files the build reads |
| [Building a quark](#building-a-quark) | `matter-quark`, the kit's version, npm packages |
| [Services and calls](#services-and-calls) | Declaring and implementing what the backend offers |
| [State](#state) | Live state in memory or a file |
| [Checking on a pace](#checking-on-a-pace) | Polling an upstream with no push signal |
| [Programs and terminals](#programs-and-terminals) | Running programs |
| [Settings and secrets](#settings-and-secrets) | Settings, secrets, setup needs |
| [Quick answers](#quick-answers) | One answer from the person's model |
| [Views and routes](#views-and-routes) | A window's places |
| [Calling from the window](#calling-from-the-window) | The window's hooks |
| [UI composition](#ui-composition) | Layout, what a window loads, dialogs |
| [Commands and the palette](#commands-and-the-palette) | Keyboard commands, palette items |
| [Styling](#styling) | Appearance variables, scoped CSS |
| [Themes and backgrounds](#themes-and-backgrounds) | Themes, the stage behind the windows |
| [The quark's page](#the-quarks-page) | Its tabs in Settings |
| [Agent tools](#agent-tools) | A method as a tool |
| [Cards](#cards) | A tool's answer drawn in the conversation |
| [Skills](#skills) | How agents learn to use it |
| [Confirmations, quark agents and notifications](#confirmations-quark-agents-and-notifications) | Allowed actions, asking, telling, its own agents |
| [Dependencies](#dependencies) | Contracts between quarks |
| [Gluons](#gluons) | Items one quark offers and others hold |
| [Web surfaces](#web-surfaces) | Web pages in its windows |
| [Testing](#testing) | `runQuark`, `startQuark` |
| [Sharing a quark](#sharing-a-quark) | Marketplaces, review, updates, removal |
| [Installation and trust](#installation-and-trust) | What it can reach, rebuilds, built-in quarks |

## The package

From `templates/examples/settings/quark.json`:

```json
{
  "id": "example-settings",
  "title": "Keyed service",
  "version": "0.1.0",
  "kit": "2026.12.28.22",
  "description": "Calls a service with a key Matter keeps; Matter draws its settings.",
  "window": {
    "width": 420,
    "height": 260
  },
  "permissions": [
    {
      "id": "use-key",
      "title": "Call the service with your key"
    }
  ],
  "secrets": [
    {
      "key": "key",
      "title": "Service key",
      "description": "The key the service gave you, from its dashboard."
    }
  ],
  "settingsPages": [
    {
      "id": "key",
      "title": "Key"
    }
  ]
}
```

`quark.json` is one flat object: what a person writes in the source, and that with every derived field in the built package (`src/sdk/build/source-manifest.ts`). A field Matter doesn't know is refused by name, and so is a derived field in a source.

| Field | What it is | Limits (`src/sdk/build/manifest.ts`) |
| --- | --- | --- |
| `id` | Its identity, with its source | Lowercase letters, digits, single hyphens; starts with a letter, ends with a letter or digit; 64 at most (`quarkIdProblem`, `src/sdk/quark-id-rules.ts`). Not one of the fixed `RESERVED_QUARK_IDS` (`src/sdk/matter-names.ts`): `matter`, `core`, `sdk`, `ui`, `testing`, `window`, `quark`, `marketplace`, `task`, `secret`, `schedule`, `html`, `subagent`, `remote`, `computer`. Not a name a plain object inherits (`Object.prototype`, such as `constructor`). Not a Windows device name (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`) |
| `title` | One line | 256 (`QUARK_TITLE_MAX`) |
| `version` | Its own version | Not empty |
| `kit` | The kit it was last made for ([the kit](#the-kit-and-its-version)) | `yyyy.mm.dd.hh` |
| `description` | One sentence for people | 200 |
| `window` | `{ width, height }`: the UI opens windows | Whole pixels, 300–2400 by 200–1600 |
| `permissions` | Allowed actions, `{ id, title }` | 10; title 60 |
| `secrets` | `{ key, title, description }`, or a family by `prefix` | 50; title 60, description 300 |
| `settingsPages` | Settings pages, `{ id, title }` | 20; title 80 |
| `guides` | How-tos on the Overview, `{ title, body }` in Markdown | 5; title 60, body 600 |
| `backgrounds` | `{ name, title }`, in picker order | 20; title 40 |
| `files` | Files the package carries, from the folder or `node_modules` | 50 |
| `bundleExternals` | Packages kept out of the bundle ([bundling](#npm-packages-and-bundling)) | Among `dependencies` or `optionalDependencies` |
| `platforms` | Some of `macos`, `linux`, `windows`; elsewhere `QUARK_PLATFORM_UNSUPPORTED` | Each once |

| Rule (`src/sdk/build/manifest.ts`) | When broken |
| --- | --- |
| A permission's or settings page's `id` and a theme's folder name are lowercase letters, digits and `-`, starting with a letter, 64 at most, and no name a plain object inherits (`constructor`). A background's `name` has the same letters and length (`VIEW_NAME`, `src/sdk/views.ts`), without the inherited-name check | The build names the field |
| Each `id` or `name` is used once in its list | "Each permission has an ID of its own", and the same for pages and backgrounds |
| A secret's `key` is 1–128 letters, digits, `.`, `_`, `:` or `-`, starting with a letter or digit; a `prefix` the same, 127 at most | The build |
| No secret is declared twice or falls under a declared prefix | "declare it once" |
| `backgrounds`, `settingsPages`, `platforms`, `permissions`, `secrets` and `files` hold at least one entry when present: leave one out rather than give `[]` | The build |
| A `files` entry is a path inside the folder, with no `..`, `\` or `:`, naming a file; it lands at its file name alone, so two names equal ignoring case are refused | "files names two files called …" |

The build derives the rest from the files present (`QUARK_SOURCE`):

| Part | File | Derived |
| --- | --- | --- |
| Backend | `src/index.ts` | `backend`, `services`, `settingRows`, `commands`, `exports`, `optionalDependencies`, `forks` |
| UI | `ui/index.tsx`; views, cards and gluon kinds in `ui/views.ts` | `renderer`, `styles`, `views`, `cards`, `gluons` |
| Icon | `icon.svg`: a single-colour glyph drawn as Matter's own are (a 24-unit grid, a stroke of 2 with round caps and joins), which Matter masks with the text colour; a plain square without one | `icon` |
| Agent tools | A method's `tool` | `operations` |
| Skills | `skills/<name>/SKILL.md`, copied as they are | `skills` |
| Themes | `themes/<name>/colors.toml`, 50 at most | `themes` |
| Files | `files` | `matter/files/<name>`, reached at `new URL("./files/<name>", import.meta.url)` |
| Contract | `public/`, a package named `@matter/<id>` | `contract` |

- A package has a backend, a UI, themes or skills. A package of only themes or skills runs nothing.
- A window, backgrounds, settings pages, styles and cards need a UI, and views need a window.
- Secrets, agent tools, gluons and contracts need a backend.

The built package keeps what the build made in `matter/` (`QUARK_PACKAGE`, `src/sdk/build/package-manifest.ts`). On loading, Matter checks that the files it runs are there: the backend's entry, the UI, the icon, the styles, each theme's `colors.toml` and the contract's `package.json` (`readManifest`, `src/home/registry.ts`). The layout:

```
quark.json                  what the source states and every derived field
skills/<name>/SKILL.md
.claude-plugin/plugin.json  the skills as the plugin matter-<id>
matter/
  backend.mjs  backend.mjs.map  ui.js  ui.css  icon.svg
  THIRD-PARTY-NOTICES.txt   when the quark bundles third-party npm packages
  themes/<name>/colors.toml  contract/  files/<name>  cards/<view>.html
```

## Building a quark

From `templates/quark-repository/package.json`, which `matter-quark new` lays over every new quark:

```json
"scripts": {
  "typecheck": "matter-quark check",
  "test": "matter-quark test",
  "check": "biome check .",
  "validate": "npm run typecheck && npm test && npm run check"
},
```

A quark repository installs, tests and builds against the installed Matter's kit, without Matter's source. There is no kit apart from an installed Matter.

The standards a quark is built and reviewed to are in [Building quarks](building-quarks.md).

### Setting up

1. Start Matter once: it prepares the kit in `<home>/kit/<sha>/`, the home being `MATTER_HOME` or `~/.matter`.
2. Add `<home>/bin` to PATH for the session: `export PATH="${MATTER_HOME:-$HOME/.matter}/bin:$PATH"`, or in PowerShell `$env:Path = "<home>\bin;$env:Path"`. Matter's own agent has it.
3. Run `matter-quark new <id>`, then `npm run validate` in the new folder.

A new quark comes with a check for its pull requests, `.github/workflows/check.yml`. Once the repository is on GitHub, every pull request runs Matter's reusable workflow (`.github/workflows/quark.yml` in Matter's repository, at `main`) on a GitHub-hosted Linux runner, with read-only permissions and no secrets: it builds the kit from Matter's `main` and, with that kit's npm, runs the quark's `npm ci`, `matter-quark link`, `check`, `test`, `biome check .` and `build`. It installs no provider: a quark that uses another's contract carries it ([Dependencies](#dependencies)).

The starter and examples `new` copies are under the MIT No Attribution licence (`templates/LICENSE`), so a quark made from them is yours and carries no notice of Matter's. Most examples' icons are Lucide's, under Lucide's own licence, which `templates/LICENSE` names.

Once Matter has prepared the home's kit, `new`, `check`, `test`, `build` and `link` work with Matter stopped. `build` writes the installable package to `dist/` in the quark's folder. `dev` is the live loop: it needs that home's Matter running, and installs the quark into it again on each change. To install a folder once, choose **Install from folder…** in **Settings → Quarks**. A Git repository of quarks, by its address or its absolute path on this computer, is added in **Marketplace** with the + (**Add marketplace**), which then offers its quarks to install ([Sharing a quark](#sharing-a-quark)).

- `package.json` names none of `@matter/sdk`, `@matter/ui`, `@matter/testing`, Effect or `@effect/atom-react`, in any of its dependency lists, or the command fails `KIT_DEPENDENCY` (`src/sdk/build/links.ts`). The kit supplies them with React's types. It may name a provider's contract, `@matter/<id>`, carried inside its own folder: [Dependencies](#dependencies) says where a contract comes from.
- Ordinary dependencies keep the repository's versions, linked or not.
- `matter-quark link` keeps Git-ignored `node_modules` links for editors, and writes the quark's permission and secret keys to `.matter/quark.d.ts` (`MatterQuarkKeys`, `src/sdk/build/quark-keys.ts`). `check`, `test`, `build` and `dev` refresh them. Refresh them after Matter updates, an npm install, or removing a throwaway home you ran `dev` or another command against (run `"<home>/bin/matter-quark" link` from a home whose kit is prepared, one Matter has started on). In a repository of quarks, `link`, `check` and `test` refresh every quark folder's links.
- Matter places the examples in `<home>/workshop/examples/`. `@matter/sdk/.kit/docs/` holds this contract and `building-quarks.md`, and `.kit/KIT-CHANGES.md` what a quark must change for each kit version since Matter's first release.

### `matter-quark` commands

| Command | What it does |
| --- | --- |
| `new <id> [--from <example>]` | `./<id>/` from the starter or that example, with `templates/quark-repository/` over it (its pull-request check, `.github/workflows/check.yml`, among them), its npm packages installed and linked. The quark's `id` is `<id>`, its title made from it, its `kit` the current one. Refuses a folder already there (`FOLDER_EXISTS`) |
| `check [folder]` | Type-checks the project, tests included, refusing what an install would. A failure shows its first 20 problems and counts the rest (`src/sdk/build/type-check.ts`). The quark's root `tsconfig.json` adjusts the compiler's options for the whole program; a subfolder's config gives imported source no separate options. Effect's checks stay on ([what fails to compile](#what-fails-to-compile)) |
| `test [folder] [filters]` | Vitest with `@matter/testing`. A first argument holding `quark.json` or `package.json` is the project; anything else filters |
| `build [folder] [--out dist]` | Checks and builds the installable package into `<folder>/dist`, or the folder `--out` names, replacing only an empty folder or a previous build, and only once the build succeeds: a failed build leaves the last one |
| `dev [folder] [--replace]` | Installs each change in the running Matter that owns the command; a change made while an install runs is installed once that one ends, as dev says. The run's first install of a quark with a window says to open it from Matter's search, ⌘K (Ctrl+K off a Mac), since it doesn't open by itself. Another `MATTER_HOME` is refused. With `--replace`, the run's installs ask to take the place of what holds the quark's ID (a quark installed from elsewhere, `QUARK_ID_TAKEN`, or a removed quark's data, `QUARK_DATA_KEPT`) until Matter has put it to the person in its window: once, whatever they answer and whatever the build does after, and again only after an install refused before asking. Without it, those two failures end with a sentence naming the flag. `dev --help` says the same |
| `link [folder]` | Refreshes the editor links |
| `home` | Makes a temporary home past the intro and prints its path |

`link`, `check`, `test`, `build` and `dev` refuse dependencies without a `package-lock.json` (`LOCKFILE_REQUIRED`), and a lockfile that links into Matter's snapshots (`LOCKFILE_EXTERNAL_LINK`).

The window's bundle is one ES module that Matter's build makes from `ui/index.tsx`: TypeScript, JSX and the CSS it imports. It takes no other loader (Sass, a worker or a lazy chunk of the quark's own: a dynamic `import()` lands in the same file) and no build-time value but `process.env.NODE_ENV`, so `import.meta.env` is undefined. A file the window needs beside its bundle, a library's worker or a font, travels through `quark.json`'s `files`.

### The kit and its version

The kit's version is the UTC hour it was made, `yyyy.mm.dd.hh` (`KIT`, `src/sdk/kit-version.ts`). It changes with the kit's public declarations, `@matter/ui/host` apart (`tests/kit-version.test.ts`), and `src/sdk/KIT-CHANGES.md` says what a quark must change for each version since Matter's first release (until then it holds one section, the kit as it is). `kit` is required in `quark.json`; a source without it is refused with the exact `"kit"` line to add for this Matter. `matter-quark new`, the workshop's copies of the examples and the build of the quarks Matter ships set it to the current kit (`fillKit`, `src/sdk/build/fill-kit.ts`).

| The source's `kit` is | What happens |
| --- | --- |
| Newer than Matter's | `QUARK_NEEDS_NEWER_MATTER` wherever Matter reads it: a listing, a review, an install, an update check, `check`, the build. `kit` is read before any other field |
| Older, and it builds | It installs |
| Older, and the build fails | `QUARK_NEEDS_UPDATE`, its own code in the report, unless it is `PROVIDER_MISSING`, Matter's own kit or home refused it (`KIT_UNAVAILABLE`, `KIT_HOME_MISMATCH`), or Matter ended the build |

For a folder, the agent reads `matter_quark_guide` from its index and rebuilds the quark's backend on the installed kit as the guide describes. For a Git commit, it is the source's own update, which the person takes in Matter: an agent changing the source would make the quark the person's. The person reads "Needs an update for this Matter", with no agent button. In the Marketplace, this failure replaces the description on its own tile and page; Install returns only when Reload or a later read lists another commit. A folder keeps Ask Matter to fix it.

### What Matter installs

Matter installs source, never `dist/`, building a scratch copy with the quark's dependency versions and the installed kit.

- It runs `npm ci` with its own npm when a package `package.json` needs has no folder in `node_modules`, and otherwise leaves them as they are. A missing optional package counts only where npm hasn't installed yet: after an install, one made for another system stays out (`packagesInstalled`, `src/installer/build.ts`).
- It requires a lockfile, and refuses install scripts that `allowScripts` in `package.json` doesn't decide.
- A failed build keeps the code of what refused it (`KIT_DEPENDENCY`, `QUARK_DECLARATION_TIMEOUT`, `QUARK_SKILL_REFUSED`, …), `PROVIDER_MISSING` when a provider whose contract it imports isn't working, and `QUARK_BUILD_FAILED` otherwise. An older kit's failure is `QUARK_NEEDS_UPDATE` ([above](#the-kit-and-its-version)). Its `guidance` is an agent's next step and its `report` the tool's output. The person reads a plain message.
- A package records `runtime`, with the compatibility epoch (`PACKAGE_EPOCH`, `src/installer/package-runtime.ts`). Matter builds it again when that isn't its own.
- The backend's `import.meta.url` is the bundle's file URL, so `createRequire(import.meta.url)` resolves from there. Other `import.meta` members are unsupported.

### npm packages and bundling

The window bundle takes React, Effect and `@matter/ui` from Matter. A backend imports only the Effect modules Matter shares with it.

Mermaid belongs to Matter's conversation parts; it is not a shared window import or a standalone kit component, so a quark that renders or parses it declares its own dependency.

`@matter/ui` is what a quark's window draws with, and the kit's version follows it. `@matter/ui/host` is Matter's page's own parts beside it (`src/ui/host.tsx`): the contexts Matter's window gives a view, with `WindowRoute`, the route's type, and `PlacesContext`, the places `defineUi`'s view gives its parts (`QuarkWindowContext`, `QuarkScopeContext`, `WindowFrameContext`, `WindowRouteContext`, `WebPagesContext`, `GluonHostContext`, `ConversationHostContext`), its conversation store and drafts. Both are the one copy Matter's window loads. The host entry is unversioned and private to Matter: a quark's window reads what it needs through `@matter/ui` (`useSidebar`, `useAgentConversation`), the build refuses the host entry in a window's own files (`QUARK_WINDOW_HOST_IMPORT`), and window tests use `@matter/testing`'s helpers instead: `matter-quark check` refuses `@matter/ui/host` in a quark's tests and the files they import, by what the import resolves to (`TS90009`).

A quark's code, its tests and window included, imports the SDK only as `@matter/sdk`, `@matter/sdk/backend` or `@matter/sdk/window`, and Effect by module (`effect/Effect`), never the `effect` barrel. `check` refuses either (`src/sdk/build/type-check.ts`).

A CommonJS package's `require` of React, Effect or `@matter/ui` in a window reaches Matter's copy too (`sharedRequires`, `src/sdk/build/window-imports.ts`).

A dependency that loads a compiled addon stays out of the backend bundle, as does one whose `dependencies` or required peers load one. An optional dependency's addon doesn't count, since a platform may not install it: a bundle that reaches it fails `QUARK_ADDON_BUNDLED` (below). The build knows an addon by `binding.gyp`, `gypfile`, `node-gyp-build`, `prebuild-install` or a `.node` file. `bundleExternals` names the rare one it can't tell: run as a program, or reading its own files.

| Rule | When broken |
| --- | --- |
| An external travels whole, files added since install included, with its runtime dependencies: its `dependencies`, installed optional dependencies and required peers, every version where npm installed it (`node_modules/.package-lock.json`) | A bundle's import fails where that copy lacks it, never loading another |
| Matter supplies none, `better-sqlite3` included | The quark lists its own |
| No `.node` file is bundled | `QUARK_ADDON_BUNDLED`: list its package |
| A bundled package needs a carried one at the version carried | `QUARK_CARRIED_VERSION_CONFLICT`: list the bundled package in `bundleExternals` too, so it travels with its own |
| Carrying needs npm's hidden lockfile | npm's linked strategy and pnpm installs are refused |

## The backend

### Services and calls

From `templates/quark/src/service.ts` and `src/index.ts`:

```ts
export class ItemGone extends CodedError<ItemGone>()("ITEM_GONE", {
  message: "Nothing changed: an item is no longer in the list.",
}) {}
// …
export const List = defineService("list", {
  state: Schema.Struct({ items: Schema.Array(Item) }),
  items: {
    output: Schema.Array(Item),
    tool: {
      title: "Read the list",
      description: "Every item, newest first, as `[{id, title, done, at}]`.",
      read: true,
    },
  },
  add: {
    input: { title: Title },
    output: Item,
    tool: {
      title: "Add an item",
      description: "Adds `title` to the top of the list, and answers with the item.",
    },
  },
  setDone: { input: { ids: Ids, done: Schema.Boolean }, errors: [ItemGone] },
  remove: { input: { ids: Ids }, errors: [ItemGone] },
});
// …
export default defineQuark({
  services: [List],
  start: Effect.gen(function* () {
    // The items live in the quark's data folder, so they outlive updates and restarts.
    const list = yield* State.stored(List.state, { file: "list.json", initial: { items: [] } });
    const lane = yield* Semaphore.make(1);
    return [
      implement(List, {
        state: list,
        items: () => Effect.map(list.get, ({ items }) => items),
        // …
      }),
    ];
  }),
});
```

`src/service.ts` declares what the backend offers, and `src/index.ts` implements it. The window, agents and tests call a member by the same ref (`List.add`).

```mermaid
sequenceDiagram
  participant C as A window or an agent
  participant M as Matter (main)
  participant Q as The quark's process
  C->>M: List.add with its input
  M->>M: allowed action on? input fits?
  M->>Q: the call, with who called
  Q->>Q: the handler runs
  Q-->>M: its output, or a coded failure
  M-->>C: the value, or the failure as data
```

One handler serves every caller. Matter refuses a disallowed call before it runs, and a handler never runs while its allowed action is off; an agent's call of an action the person hasn't decided meets Matter's own card first ([Allowed actions and confirmations](#allowed-actions-and-confirmations)).

#### Declaring a service

In `defineService(name, members)`, a bare `Schema` member is live state, an object with `state` is a state with an input (below), and any other object is a method:

| Field | What it does | Default |
| --- | --- | --- |
| `input` | Fields decoded strictly: a missing, mistyped or unknown key fails `INVALID_INPUT`. `{}` takes only an empty object, as no `input` does. With no `input`, a window passes nothing and an agent `{}`; with `input: {}`, both pass `{}`. A value the quark's own check refuses keeps its field diagnosis (`day: Use a date like 2026-11-12.`) in the person's message. Shape advice stays in `agentGuidance`. Checks supply their diagnosis with `{ message }` (`Schema.isPattern(pattern, { message })`) or the text their `Schema.makeFilter` returns | No input |
| `output` | What it answers | Nothing |
| `errors` | `CodedError` classes, each a `Schema.TaggedError`, that a caller can act on | Matter's own only |
| `permission` | The allowed action it needs | None |
| `timeout` | Its deadline, apart from the person's time deciding: a duration (`"2 minutes"`) of whole milliseconds, 1 ms to an hour (`QUARK_LIMITS.callMaxMs`) | 30 s (`callMs`) |
| `tool` | It is an agent tool too ([Agent tools](#agent-tools)) | None |

| Rule (`src/sdk/service.ts`) | When broken |
| --- | --- |
| A service's name is lowercase letters, digits and `-`, starting with a letter, 64 at most | `TypeError` as the module loads |
| A service has at least one member; a member's name is camelCase, 64 at most, and any verb an author reaches for (`use`, `call`, `name`, `key`), but not one every object has (`constructor`, `toString`). A contract's member also takes none its key or client has (`use`, `key`, `of`, `pipe`, `name`, `availability`) | `TypeError`, which names the member, and a type error for a contract's |
| `forks`, `shell`, `settings` and `gluons-<kind>` are Matter's hooks into a quark, which no service of its own takes | `TypeError` |
| A state with an input has no `output`, `permission`, `timeout` or `tool`, and no `publicInterface` takes one yet | `TypeError`, naming the member |

A method's `timeout` includes the wait for any lane before its work: bound that wait and refuse before an irreversible step rather than be cut off after it.

A **state with an input** is `{ input, state, errors? }` (a follow in code). Its handler takes the input and returns `{ state, work? }`. Make the state with `State.memory` or `State.stored`; `work` feeds it.

| Rule | Consequence |
| --- | --- |
| One handler per input per run | Readers share it. |
| First reader opens; last reader releases shortly after leaving | An immediate return can keep it alive. |
| Opening, or waiting for earlier cleanup | 30 s, then `QUARK_TIMEOUT`. |
| Work | No deadline. Ending successfully leaves the last value without notifying readers. Work that keeps the value current must stay running. |
| Work interrupted outside Matter’s release | Readers fail `ABORTED`. |
| Handler context | No `Call`; undeclared failures fail `NotInErrors`. |
| Held follows, including those cleaning up | At most 64; another fails `FOLLOW_LIMIT`. |

Live state owns runtime ordering and recovery.
| `defineQuark`'s `services` lists each service once | "services lists … twice" |

#### Running

`src/index.ts` default-exports `defineQuark({ services, uses?, provide?, settings?, commands?, start })`.

- `start` returns `[implement(Service, handlers), …]` for exactly the listed services. A state member takes what `State` made for it, a method a function from its input to an Effect, and a state with an input a function from its input to an Effect of `{ state, work? }`. A service with a tool that `describes` its calls takes a third argument, its describers ([Saying a call in one line](#saying-a-call-in-one-line)).
- `start` has 10 s (`QUARK_LIMITS.activationMs`), or the quark fails `QUARK_START_FAILED`.
- The build imports the definition to read it. Its top-level code runs then, and `start` never does: do no work at import. Reading it, and `ui/views.ts`, has 10 s (`READ_MS`, `src/sdk/build/declaration-process.ts`), or the build fails `QUARK_DECLARATION_TIMEOUT`.
- The services `start` implements and the versions `uses` lists are the ones the build read. A definition that drifted from its manifest fails `QUARK_DECLARATION_CHANGED`: build it again (`src/quark-host/quark-process.ts`).
- What `start` acquires lives for the run, and `Effect.acquireRelease` releases it at stop.
- `provide` is a layer of the quark's own services, such as an upstream's client.
- `Quark` gives `id` and `dataDir`. Use service helpers such as `Quark.background(work)` and `Poller.every(...)`; reading methods off an instance bypasses their type checks.
- In `start`, `Effect.forkScoped` forks into the run’s scope.
- `Quark.background(work)` lets handler-started work outlive its call. It runs as the quark, retains the caller’s other services and has no `Call`. It returns its fiber; run shutdown interrupts it. An unhandled failure ends that work and is logged.
- A defect is logged once where it first ends a fiber, including a joined fiber. Interruptions and declared failures are not defects.
- Call-only services (`Windows.open`, `Person.confirm`, `ask`, `pick`, `Call.attach`) used after that call answered die as a quark bug (`src/quark-host/call-life.ts`).
- `Effect.log` writes to the quark's Log. What it prints is discarded.

Matter's parts are services of `@matter/sdk/backend`, typed in `src/sdk/backend/services.ts`.

#### The call

A call is a method running for someone: the person in a window, an agent, or another quark. Only a call can use `Person.confirm`, `ask` and `pick`, or `Windows.open`. Outside a call the quark asks as itself, with `Quark.confirm` ([allowed actions](#allowed-actions-and-confirmations)). `yield* Call` gives:

| Member | What it is |
| --- | --- |
| `caller` | `{ kind: "matter" }`, `{ kind: "window" }`, `{ kind: "agent" }`, or `{ kind: "quark", quark, title }` |
| `agent` | The agent where the call began, stamped by Matter through every relay (`CallAgent`, `src/sdk/call-agent.ts`): `{ id, kind, name, access }`, a quark's with `quark: { id, title }` for whose it is. It carries no key. None for the person. Its `name` is Matter's word for it, which a card can show as who asked: "Matter", a quark's agent's recorded name, what an outside client called itself as it connected, or the paired computer's device name for a remote call or linked helper. A local helper is heard under its parent's ID and access; a linked helper running here for another computer gets its own `outside` session per open life (`computer:<device>:<tree>:<helper>:<life>`), stable `conversation` ID (`outside:computer:<device>:<tree>:<helper>`), its own access, `matterAsks: true` while its mode here is known to be Asks (so quarks don't double-prompt), and `gone` when its tree closes or its computer is unpaired. Nothing a quark says sets it |
| `ownAgent` | Its key when it is one of this installation's agents: the only key a handler sees |
| `toolCall` | Matter's ID for an agent's tool call, which its card has too |
| `attach(...parts)` | Parts after the answer, for agents ([Agent tools](#agent-tools)) |

#### Failures

From `templates/examples/tools/src/service.ts`:

```ts
export class AlreadySent extends CodedError<AlreadySent>()("ALREADY_SENT", {
  fields: { to: Schema.String },
  message: ({ to }) => `This was sent to ${to}.`,
  agentGuidance: "Don't send it again; send something else if the person asks.",
}) {}
```

- A failure a caller can act on is a `CodedError` in `errors`. Its `_tag` is its code, in UPPER_SNAKE_CASE (`TypeError` otherwise, `src/sdk/coded-error.ts`). The class owns its words, and a handler passes data: `yield* new AlreadySent({ to })`.
- `message` is a string, or a function of its `fields` (`CodedErrorWords`, `src/sdk/coded-error.ts`).
- `guidance` is the next step, for the person too: words, or a function of the fields as `message` is, answering nothing where a case has none. `agentGuidance` is for agents alone, and is written the same two ways.
- An agent reads a coded failure as data, `{ ok: false, code, message, guidance?, …fields }`. Its `guidance` there is `agentGuidance` where the failure has one (`codedResult`, `src/sdk/mcp-results.ts`).
- `unsent: ["description"]` leaves a field used only to make its words out of the detail an agent reads, as Matter's own failures do. The original failure keeps that field for the quark's own catch; data a caller needs, such as an ID or a path, stays sent.
- `cause: Schema.Defect()` wraps another failure, and `cause` can be nothing else. Matter logs it and never sends it to a window or an agent.
- A declared failure reaches its caller (a window, a consumer, a test) as its own class when its sent fields can rebuild it: they cross as JSON and are decoded again, and its `cause` stays in the quark's log. If a required field is `unsent`, the caller gets a coded `MatterFailure` with the original words and sent detail (`failureWire`, `src/sdk/coded-error.ts`).
- Matter's own failures (`PERMISSION_OFF`, `DECLINED`, `DEPENDENCY_UNAVAILABLE`, …) are `MatterFailure`s, which any method may fail with undeclared.
- A throw or `Effect.die` is a bug: the caller reads an unexpected failure, and the Log keeps the cause.
- Three of Matter's own failures are coded that weren't. An agent read each as `{"error": "<the sentence>"}` with `isError`; it now reads coded data without `isError`:
  - A tool of Matter's that asked Matter and got no answer in time (its windows, marketplaces, installs, schedules, a secret): `{ "ok": false, "code": "MATTER_SILENT", "message": "Matter did not answer", "guidance": "The outcome is unknown. Inspect the affected state before retrying; use matter_log for any recorded failure." }`, or `"Matter's window did not answer"` from a window tool.
  - `matter_skill`, for a skill whose file can't be read: `{ "ok": false, "code": "FILE_UNREADABLE", "message": "The quark's skill couldn't be read.", "guidance": "<file>: <system reason> Check the installed skill file and folder before trying matter_skill again." }`.
  - A call whose input isn't JSON: `{ "ok": false, "code": "INVALID_INPUT", "message": "A call's input is not JSON" }`. An agent's tool input and a window's call are checked before they get that far, and already failed `INVALID_INPUT` in their own words: only a call Matter makes itself meets this one.
- Two problems Matter shows have a code that had none. A marketplace whose quark.json sits in a folder its commit doesn't name reads `problem: { "code": "MARKETPLACE_FOLDER_MISSING", "message": "The marketplace lists a quark whose folder is missing." }`, on the Quarks page and in `matter_marketplaces`. What the disk refused while Matter made its workshop ready is `DISK_FAILED`, with a plain message on the Quarks page and the disk's diagnosis in `agentGuidance`.
- An interrupted call ends its handler, with an unknown outcome unless it never started.

Members cross the wire as JSON (`wireOf`, `src/sdk/service.ts`). An input and an answer cross in their JSON form (`Schema.toCodecJson`), so a `Date` answer arrives as its string and decodes back. A result is at most 4 MB (`QUARK_LIMITS.resultBytes`), and an agent's request at most 1 MB (`MCP_REQUEST_BYTES`, `src/quark-host/endpoint-access.ts`). The result's limit holds for every caller, and the request's for agents alone: a window's or another quark's input has no byte limit of Matter's, so give a field a length check where its size matters, as the starter's `Title` keeps a title to 200 characters.

The build refuses what JSON Schema can't describe exactly (`wireRefusal`, `src/sdk/build/wire-json-schema.ts`). It checks an input's encoded form, a state, a card tool's answer and a contract's members for a `Date` or class instance, an unconstrained value, a number other than `Schema.Finite` or `Schema.Int`, a pattern with flags, `undefined`, a bigint or a symbol. An input's string may not check its length in UTF-16 units (`Schema.isMinLength` above 1, `Schema.isMaxLength`, `Schema.isBetweenLength`), which JSON Schema counts in code points: the refusal names the code-point check to use (`Schema.isMinCodePoints`, `Schema.isMaxCodePoints`, `Schema.isBetweenCodePoints`). Effect's own `Schema.Json`, any JSON value, crosses as an input or an answer: its decoder checks it is JSON.

A method's input becomes strict Draft-07 JSON Schema. A homogeneous non-empty array is written with one `items` schema and `minItems`, preserving what it accepts in both Draft-07 and 2020-12. Positions that differ only in how they are described (`description`, `title`, `examples`, `default`) are one kind; the item then carries no description, since none is true of every position. An agent tool's input must validate and compile in both dialects at build. The package reader checks only for positional tuples and dialect-specific validation keywords, with the tool's name and schema path. Use an object with named fields for different positions. Window-only methods can still take tuples. The endpoint advertises no output schemas, since Matter may answer in a tool's place.

Permission and secret keys are typed from `quark.json` (`src/sdk/build/quark-keys.ts`). As it runs, a computed secret key `quark.json` doesn't declare fails `SECRET_UNDECLARED`, and `Quark.allowed` of an undeclared permission answers `false`.

#### What fails to compile

Each misuse fails with a type naming the fix (`tests/effect-sdk-types.test.ts`):

| Misuse | Error |
| --- | --- |
| A contract version not in `uses` | `NotInUses<"provider/name@v1">` |
| `Windows.open` or `Person.confirm` in `start`, a poll, a `tell` or forked work | `OnlyInACall<…>` |
| A requirement nothing supplies, or one widened to `unknown` | `Unprovided<Service>` |
| A map typed `Handlers<S>` whose handlers need a service | The map: name what they need, `Handlers<S, Call \| Site>` |
| `change` on a state that is a number, a string or a boolean | The call: `set` it |
| A listed service not implemented, or the reverse | `NotImplemented<…>`, `NotInServices<…>` |
| A handler failing beyond its `errors`, a plain `Error` included | `NotInErrors<"CODE">` |
| A command running an unlisted service's method | `NotInServices<…>` on `commands` |
| A poll check or forked work failing with a plain `Error` | `NotCoded<…>` |
| A test's `agent.call` of a method without `tool`, or `startQuark`'s `call` of another quark's | The test's call |
| A handler of the wrong shape, a Promise, or a member missing or extra | `implement`'s argument |
| A tool that `describes` its calls without a describer, a describer for another member, or one answering other than text | `implement`'s call |
| A describer that needs `Call` | `OnlyInACall<…>` on `implement`'s call |
| A state member given the `State` made for another member | `implement`'s argument |
| A failure field named `message`, `guidance`, `agentGuidance`, `_tag`, `name`, `stack`, `ok`, `code` or `detail`; a contract member named `use`, `key`, `of`, `pipe`, … | The declaration |
| A live value changed in place | The window's call |

`check` also refuses what Effect's language service flags (`EFFECT_PLUGIN`, `src/sdk/build/type-check.ts`), and a `tsconfig.json` can't turn it off. That is an Effect left unrun or returned without `yield*`, a requirement or failure the type drops, an Effect run inside an Effect, a timer outside Effect and a second copy of Effect. It is also a plain `Error` or `unknown` failure, and `JSON` or a synchronous Schema call inside an Effect, which tests under `test/` may use.

### State

From `templates/quark/src/index.ts`:

```ts
const list = yield* State.stored(List.state, { file: "list.json", initial: { items: [] } });
// …
yield* list.change((draft) => {
  draft.items.unshift(item);
});
```

```mermaid
sequenceDiagram
  participant H as A handler
  participant S as The stored state
  participant M as Matter (main)
  participant W as Each window
  H->>S: change(draft => …)
  S->>S: validate, write the file
  S->>M: only what changed
  S-->>H: succeeds
  M->>W: passed on, unread
  W->>W: redraws where its pick changed
```

The backend owns every fact, and a window keeps only drafts.

- `State.stored(ref, { file, initial, version?, migrate? })` keeps a member in a JSON file in the data folder, which updates and reinstalls keep. `file` is a name, never a path, and one state owns it at a time: another fails `STATE_UNREADABLE` (`src/quark-host/quark-state.ts`). `State.memory(ref, initial)` keeps it for the run.
- Each has `get`, `set`, `change(draft => …)` and `changes`, a Stream of the value now and each new one. `change` changes its draft at once: a callback that returns a Promise is refused. What is placed in a draft is copied there, a row taken out of it and put back too: edit it first, or read it again where it now is.
- A state is any JSON value. `change` is for an object or an array. A number, a string, a boolean or null is `set` whole and has no `change`; a state that may be null is changed only while it isn't.
- A write the schema refuses (a check, an unknown key) is the quark's bug: it dies, and nothing is saved or shown. Check a person's input in the method's `input`.
- A stored write is saved, and its change sent, before it succeeds. Before a save replaces the file, Matter asks the system to flush the new file's contents to the drive: on macOS through the drive's own cache, and where a file system refuses that, with the weaker sync it offers. An ordinary save doesn't sync the folder, so a power cut can undo its rename: the earlier whole file reappears, or a first save is absent, never a partial file. That costs a few milliseconds a save: fine for a person's actions, not for a loop or each frame of a drag. A save that fails fails the write with `StateWriteFailed`, whose code is `STATE_WRITE_FAILED`, and sends nothing. Stopping waits for writes.
- A missing file starts as `initial`, saved at once: `State.stored` fails `STATE_WRITE_FAILED` where it can't be. A file that can't be read for any other reason, or doesn't decode, fails `start` with `STATE_UNREADABLE` and stays untouched: it never starts as `initial`.
- A state schema has no transformation (`checkStateSchema`, `src/sdk/build/wire-json-schema.ts`).

### A stored shape that changes

Every stored file, the quark's settings (`settings.json`) included, is one envelope, whatever its value (an object, an array, a number, a string, a boolean or null):

```json
{ "version": 2, "data": { "notes": [{ "text": "Buy milk" }] } }
```

`version` is the state's `version`, a whole number from 1 (1 when it names none). Raise it when the shape changes, and give `migrate(data, from)`: a plain, synchronous function from a file's `data` at version `from` to this version's value. A quark several versions on steps through each inside it. The types refuse a `version` above 1 with no `migrate`, a `migrate` with no version above 1 (it would never run), and a `file` named as a copy is (`<name>.v<n>.bak`, `<name>.v<n>.<m>.bak`), so the build refuses them. Where the types couldn't see it (a version that isn't a whole number from 1, one above 1 with no `migrate`), the state dies as it opens; a file named as a copy fails `STATE_UNREADABLE` before anything is read.

From `templates/examples/stored/src/index.ts`, at version 3, which steps a file from version 1 to 2 and then to 3, and one from version 2 to 3. Each older shape is decoded strictly: a key it didn't have is refused, never dropped.

```ts
/** What version 1 kept: each note as its text alone. */
const Version1 = Schema.Struct({ notes: Schema.Array(Schema.String) });
/** What version 2 kept: each note with when it was added. */
const Version2 = Schema.Struct({
  notes: Schema.Array(Schema.Struct({ text: Schema.String, at: Schema.NullOr(Schema.String) })),
});

/** Decoding that refuses a key the version didn't have: a throw leaves the
 * file as it was and stops the quark from starting. */
const STRICT = { onExcessProperty: "error" } as const;

/** Each step takes a file's data one version up. */
const toVersion2 = (data: unknown): typeof Version2.Type => ({
  notes: Schema.decodeUnknownSync(Version1)(data, STRICT).notes.map((text) => ({ text, at: null })),
});
const toVersion3 = (data: typeof Version2.Type) => ({
  notes: data.notes.map((note) => ({ ...note, pinned: false })),
});

const notes = yield* State.stored(Notes.state, {
  file: "notes.json",
  initial: { notes: [] },
  version: 3,
  migrate: (data, from) =>
    toVersion3(from === 1 ? toVersion2(data) : Schema.decodeUnknownSync(Version2)(data, STRICT)),
});
```

```mermaid
flowchart TD
  open["State.stored opens file"] --> missing{"a file?"}
  missing -- "none" --> initial["saves initial at version"]
  missing -- "yes" --> envelope{"version and data, nothing else?"}
  missing -- "not UTF-8" --> refused["STATE_UNREADABLE, untouched"]
  envelope -- "no" --> refused
  envelope -- "yes" --> which{"its version"}
  which -- "newer" --> refused
  which -- "equal" --> decode{"data fits the schema?"}
  decode -- "no" --> refused
  decode -- "yes" --> ready["the state"]
  which -- "older" --> copy["keeps a copy, synced: file.vFROM.bak, or the next free name"]
  copy --> migrate["migrate(data, from)"]
  migrate --> check{"fits the schema?"}
  check -- "yes" --> replace["replaces the file at version, whole and synced, if unchanged since read"]
  replace --> ready
  copy -- "fails" --> failed["STATE_MIGRATION_FAILED, untouched"]
  migrate -- "throws" --> failed
  check -- "no" --> failed
  replace -- "fails" --> failed
```

| What the file holds | What opens |
| --- | --- |
| Nothing | `initial`, saved at `version` |
| `version` equal to the state's | `data`, decoded strictly; one that doesn't fit fails `STATE_UNREADABLE` |
| `version` newer than the state's | Nothing: `STATE_UNREADABLE`, the file untouched, in words that name the file and both versions and say that updating the quark opens it again |
| `version` older than the state's | The migrated value, saved at `version` once the copy is whole and the schema accepts it |
| Anything else: bytes that aren't UTF-8 (never repaired), no envelope, another key beside `version` and `data`, a version that isn't a whole number from 1 | Nothing: `STATE_UNREADABLE`, the file untouched |

- The copy is made before `migrate` runs, and never written over another. It is `<file>.v<from>.bak` beside the file, used again where that name holds the same bytes; where it holds others it stays, and the copy is `<file>.v<from>.2.bak`, then `.3`, the first name free or holding these bytes. It is private to the person's account, and Matter never removes one.
- The copy, its name and the folder are on the disk before the migrated file is written; that file is synced before it is renamed over the old one, and only while the old one still holds what was read, so a slower migration never writes over one another process already migrated. After the rename the folder is synced too, so the migration's rename is kept as far as the system's flush reaches. A kill leaves the file as it was or migrated, with the copy whole. If the folder's sync fails after the rename, the start fails `STATE_MIGRATION_FAILED` with `replaced: true`, and the words say Matter couldn't confirm the update and where the data from before it is, not that the file is untouched: the next start opens the file at this version, or, should a power cut undo the rename, migrates the old file again and uses its copy again.
- A copy that can't be made, a `migrate` that throws, a result the schema refuses, or a final save that fails fails `start` with `STATE_MIGRATION_FAILED` (`StateMigrationFailed`): the file is as it was (or as the other writer left it), the quark's log says which step failed and why, and the failure's words tell the person their data is untouched and where the copy it used is (its `copy` field, where one was made). That quark alone fails to start.
- Nothing converts a file written before envelopes: it has none, and is refused unchanged like any file that isn't this format.
- A test starts the quark on a file of an older version with `runQuark({ data })` and reads `quark.dataDir`; one that fails to start answers each call `QUARK_NOT_RUNNING`, whose `detail.cause` is the start's code (`templates/examples/stored/test/stored.test.ts`).

### A database of its own

The kit has no SQLite API. A quark that keeps its own database (`better-sqlite3`, its own pinned dependency) versions it the one way the official quarks do, in `start`, and opens it for writing only once its version is known:

1. Read its version with a read-only connection (`readonly: true, fileMustExist: true`), from `PRAGMA user_version`. Opened read-write, even to read, SQLite checkpoints a WAL file into the database and removes it as the connection closes, and creates a file where there was none; read-only, it leaves the database's bytes as they are, and may add sidecars: a `-shm` index, and on macOS, for a WAL-mode database closed cleanly, an empty `-wal`.
2. No file, or version 0 with nothing in `sqlite_schema`, is new. Version 0 with tables is an older format from before versions: recognise it and copy it first, or refuse it untouched. Both refusals are coded failures of the quark's own, and leave the database untouched: one newer than the code's names the file and both versions and says that updating the quark opens it (`NotesTooNew`); one below 1 that the quark doesn't recognise says the file isn't one it keeps (`NotesUnknown`).
3. An older one is copied whole before any step, with `VACUUM INTO` from the read-only connection, which copies what the WAL holds too. Never over another copy: `<file>.v<from>.bak`, else the first free `<file>.v<from>.<n>.bak` from 2 (a VACUUM copy isn't byte for byte the same twice, so none is used again). `VACUUM INTO` fills a hidden file made empty and private (`0600`) by an exclusive create; synced, it is hard-linked to the copy's name, which never replaces a file there, then the folder is synced, and the hidden file is removed whatever happens. So no copy's name ever shows a partial copy, and a failed copy leaves nothing beside the database, which is untouched. On Windows a file is synced through a handle opened for writing (`r+`), and a folder isn't synced.
4. Then open it for writing, and run each step from its version to the code's in a transaction of its own with its `PRAGMA user_version`: a step that fails leaves the database at the last whole step.
5. Every call to the database, the read-only ones included, is inside `Effect.try`, whose `catch` makes the quark's coded failure.

From `tests/fixtures/own-database.ts`, which `tests/own-database.test.ts` runs on real databases (new, each step, a failing step rolled back, a newer one refused with its WAL file still there, an unknown one, a copy already there, a copy that can't be made), after its imports, its steps, `VERSION = STEPS.length` and its coded failures:

```ts
/** Puts the bytes of `file` on the disk, opened for writing as Windows
 * needs to flush a file. */
const syncedFile = (file: string) => {
  const handle = openSync(file, "r+");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
};
/** Puts the names in `folder` on the disk; Windows gives no folder to sync. */
const syncedFolder = (folder: string) => {
  if (process.platform === "win32") return;
  const handle = openSync(folder, "r");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
};

/** The version `file` holds, read without write access: none where there is
 * no file, or an empty database at version 0, which is new. */
const versionOf = (file: string): number | "new" => {
  if (statSync(file, { throwIfNoEntry: false }) === undefined) return "new";
  // Read-only, it never checkpoints or removes a WAL file, nor creates the
  // database; it may leave sidecars beside it, an empty -wal and a -shm index.
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const at = Number(db.pragma("user_version", { simple: true }));
    if (at !== 0) return at;
    return db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get() === undefined ? "new" : 0;
  } finally {
    db.close();
  }
};

/** A whole copy of `file` at version `at`, on the disk, at the first of its
 * names that is free: `<file>.v<at>.bak`, then `.v<at>.2.bak`, and on.
 * VACUUM INTO fills a hidden file, made empty and private, from a read-only
 * connection; synced, it is linked to the copy's name, which never replaces
 * what is there, so no name ever shows a partial copy. The hidden file goes
 * whatever happens. */
const copied = (file: string, at: number): string => {
  const hidden = join(dirname(file), `.${basename(file)}.${process.pid}.${randomUUID()}`);
  try {
    closeSync(openSync(hidden, "wx", 0o600));
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      db.prepare("VACUUM INTO ?").run(hidden);
    } finally {
      db.close();
    }
    syncedFile(hidden);
    for (let nth = 1; ; nth++) {
      const copy = nth === 1 ? `${file}.v${at}.bak` : `${file}.v${at}.${nth}.bak`;
      try {
        linkSync(hidden, copy);
      } catch (cause) {
        if (cause && typeof cause === "object" && "code" in cause && cause.code === "EEXIST")
          continue;
        throw cause;
      }
      syncedFolder(dirname(copy));
      return copy;
    }
  } finally {
    rmSync(hidden, { force: true });
  }
};

/** Opens the quark's database in `dataDir` at VERSION for the run: a newer
 * or unknown one refused untouched, an older one copied, then stepped. */
export const openNotes = (dataDir: string) =>
  Effect.gen(function* () {
    const file = join(dataDir, FILE);
    const at = yield* Effect.try({
      try: () => versionOf(file),
      catch: (cause) => new NotesUnreadable({ cause }),
    });
    if (at !== "new" && at > VERSION) return yield* new NotesTooNew({ saved: at });
    if (at !== "new" && at < 1) return yield* new NotesUnknown({ saved: at });
    const copy =
      at === "new" || at === VERSION
        ? undefined
        : yield* Effect.try({
            try: () => copied(file, at),
            catch: (cause) => new NotesNotCopied({ cause }),
          });
    const db = yield* Effect.acquireRelease(
      Effect.try({
        try: () => new Database(file),
        catch: (cause) => new NotesUnreadable({ cause }),
      }),
      (db) => Effect.sync(() => db.close()),
    );
    yield* Effect.try({
      try: () => {
        if (process.platform !== "win32") chmodSync(file, 0o600);
        db.pragma("journal_mode = WAL");
        // Each step and its version in one transaction: a step that fails
        // leaves the database at the last whole one.
        for (const [index, step] of STEPS.entries())
          if (index >= (at === "new" ? 0 : at))
            db.transaction(() => {
              db.exec(step);
              db.pragma(`user_version = ${index + 1}`);
            })();
      },
      catch: (cause) => new NotesNotMigrated(copy === undefined ? { cause } : { copy, cause }),
    });
    return db;
  });
```

### Checking on a pace

From `templates/examples/notify/src/index.ts`:

```ts
// A check reads which reminders are due; its tell says them to the
// person, which keeps checks running while nothing of the quark is on screen.
const tell = (checked: Exit.Exit<{ now: number; due: readonly Reminder[] }>) =>
  Effect.gen(function* () {
    if (Exit.isFailure(checked)) return;
    const { now, due } = checked.value;
    const notification = notificationOf(due);
    if (!notification) return;
    yield* Person.notify(notification);
    yield* reminders.change((draft) => {
      draft.due = draft.due.filter((r) => Date.parse(r.at) > now);
    });
  });
const checkNow = yield* Poller.every("10 seconds", check, { tell });
```

Use `Poller.every` when an upstream offers neither push events nor a blocking read. Do not write a repeating check loop. `Effect.sleep` remains available for debounces, delays and bounded waits.

The check/build rejects backend imports of `effect/Schedule`, `node:timers` and `node:timers/promises`, timer calls and `Effect.run*` (including `*With` forms). It checks the backend’s own imported files outside tests (`src/sdk/build/backend-rules.ts`). This name-based check catches ordinary mistakes; aliases can bypass it.

| Rule | Held by |
| --- | --- |
| `gap` after each check, 10 s (`MIN_PACE_MS`, `src/quark-host/poller.ts`) to 2,147,483,647 ms (`MAX_PACE_MS`), longer with jitter after a failure | A gap outside it dies with a `RangeError` |
| One check at a time; `checkNow` joins or starts one | The poller |
| A failed check has one hearer, who owns its log line: `tell` when given; else a `checkNow` caller waiting on it as it ends (it gets the failure: logging, handling or swallowing it is the caller's); else the poller, once. An interruption is never logged | The poller |
| Paused while nothing of the quark is on screen: its windows, its page in Settings and its gluons drawn in other windows all count. A hidden Matter page, minimized window or background tab counts nothing. Unless `tell` or `unseen: true` is given, a check resumes once something is shown and the gap since the last check ended (a failure's backoff, after one) has passed: never sooner, and never beside a check that runs | The poller |
| `tell(now, before)` gets each check's `Exit` and the last, for a quark that tells someone what changed. A failed `tell` is logged and changes neither the pace nor the backoff | The poller |
| `unseen: true` in `Poller.every`'s options keeps checks running off screen for what agents or the person's work read at any time, such as a clone kept current. Never for redrawing a view; check less often what stays unchanged | The quark's declared purpose; the same gap, backoff and single check still hold |
| A check has its own scope and no call. It has the other services of whoever started the poller | `OnlyInACall` at compile |
| A check fails only with a coded failure | `NotCoded` at compile |

### Programs and terminals

From `src/sdk/backend/services.ts`, the `Processes` service:

```ts
readonly command: (
  file: string,
  args: readonly string[],
  options?: CommandOptions,
) => Effect.Effect<Command, ProcessFailed, Scope.Scope>;
readonly pty: (
  file: string,
  args: readonly string[],
  options: CommandOptions & { readonly cols: number; readonly rows: number },
) => Effect.Effect<Pty, ProcessFailed, Scope.Scope>;
```

- A command runs exactly that program, with no shell. Arguments are separate strings.
- Its scope's end ends its whole process group.
- A `Command` has `pid`, `stdout` and `stderr` Streams, `write`, `end`, `stop` and `exited`. `write` sends input a program must read from stdin, such as a secret that must not be an argument; a program a person types to still runs under `Processes.pty`. `stop` ends the program and its group now, as its scope's end does, and fails `PROCESS_FAILED` with reason `COMMAND_NOT_ENDED` when Matter couldn't verify it is gone, or `HOME_FILE_WRITE_FAILED` when it ended but Matter couldn't write that down; a scope's end only logs that, so a quark that must know (a row it keeps while the program holds a port) stops it first. `pid` is its program's process ID, for telling its own program from another's (the one listening on a port); it stays Matter's to end. `end` closes stdin after the writes already sent, so a program reading to EOF can finish, and output stays readable.
- `exited` is `{ kind: "exited", code }` or `{ kind: "signalled", signal }`. A refusal fails `PROCESS_FAILED`.
- A `Pty` has `output` (UTF-8 text), `write`, `resize(cols, rows)` and `exited`. Its scope's end hangs up the terminal.

| Limit | Value |
| --- | --- |
| `commands` held at once (`QUARK_LIMITS`, `src/sdk/limits.ts`) | 32 |
| `ptys` held at once | 16 |
| `ptyCells`, each way, whole cells | 1 to 1,000 |
| `ptyOutputAheadBytes`, past which the program waits | 128 KB |
| A program starts within (`COMMAND_START_MS`, `src/quark-host/command-protocol.ts`) | 10 s |
| Arguments | 4,096 |
| `file`, each argument, `cwd` and each `env` value | 32,768 code points, no NUL; `file` and `cwd` not empty |
| An `env` name | 1–256 code points, no `=` or NUL |
| The whole request, as JSON | 128 KB |

Each refusal is `PROCESS_FAILED`, with a `reason`: `COMMAND_NOT_FOUND` for a program that isn't there (as the system looks one up), `COMMAND_START_FAILED` for one that can't start (a file it may not run, a folder that isn't one), `COMMAND_INVALID_REQUEST` for a request of the wrong shape or size (`src/quark-host/process-natives.ts`), `COMMAND_BUSY` past the commands held at once, `PTY_LIMIT` past the terminals, and `COMMAND_START_TIMEOUT` for a program that didn't start in time. Output past its buffer waits and fails nothing. Without `cwd`, a terminal starts in the quark process's current folder (`src/quark-host/processes.ts`).

### Settings and secrets

From `templates/examples/settings/src/service.ts` and `src/index.ts`:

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
// …
request: Effect.fn(function* () {
  const key = yield* secrets.get("key");
  if (Option.isNone(key)) return yield* new NoKey({});
  // A real service receives Redacted.value(key.value) here; it never reaches the window.
  return yield* Settings.get(settings.reply);
}),
```

#### Settings rows

- `defineSettings` declares rows (`Setting.toggle`, `select`, `number`, `text`, `secret`), each with `title`, `help` and `synonyms?`. `defineQuark({ settings })` lists them, every row its backend declares: the build refuses one it doesn't list, naming the setting (`declarationsOf`, `src/sdk/build/declaration-reader.ts`).
- A key is camelCase, 64 at most, and neither `set` nor `reset`. A default is one of its values. A text holds `maxLength` code points, 10,000 by default.
- `Setting.text({ multiline: true, … })` draws a field that grows to eight lines, then scrolls. Text rows save on leaving the field; `maxLength` counts code points as for a single line.
- A `select` offers at least one option and no value twice. A `number`'s `min` is at most its `max`, and a `step` is more than 0. Each refusal is a `TypeError` as the module loads (`src/sdk/settings.ts`).
- The backend reads `Settings.get(ref)` when it uses the value, or follows `Settings.changes(ref)`, its value now and then each new one, to act when the person saves it. One not listed fails `NOT_LISTED`. A window's `useSetting(ref)` is `[value, set]`, and `set` never rejects.
- A narrowed `SettingSpec.schema` refuses a value with `<Title>: <schema message>` when its schema supplies a message, or `<Title> can't be that.` otherwise. The same words appear under the field and in an agent's failure answer.
- Matter keeps only changed values, in the quark's `settings.json`: a value set back to its default is removed, as Reset removes it, so a default an update changes reaches whoever never chose another. A value that no longer fits reads as its default.
- `client.openSettings({ setting: settings.reply })` opens this quark's Settings tab at that row, focusing and marking it as a setup link does. Name a row as `Setup.needs` does; an unknown row fails `NOT_LISTED`.
- Matter draws the rows on the quark's Settings tab, with Reset on changed rows, and Settings search finds them. A row takes what the quark's `set` takes, by the row's own schema: a `number` any value in its range (its `step` only paces the field's arrows), a `text` up to `maxLength` code points. Each row says in itself why it refused a draft or a change failed, and waits on its own change alone. Settings' Restore defaults lists and resets the changed rows of running quarks too. A stopped quark shows no controls.

#### Settings pages

`quark.json`'s `settingsPages` lists the quark's own pages (`defineQuark`'s `settings` are rows). They follow Matter's rows on the Settings tab of [its page](#the-quarks-page), in that order: the first goes on from the rows, so a page of rows whose choices only the running quark knows reads as part of them, and each after it is under its title. `defineUi({ settingsPages: { <id>: Component } })` draws each while the quark runs, with a window's hooks; its IDs are the generated `SettingsPageKey`, so a page quark.json doesn't name fails to compile. `client.openSettings("<id>")` opens the tab at that page, by the same keys; with no argument it opens the quark's Overview.

#### Secrets

- `quark.json`'s `secrets` declares each key or prefix. Matter refuses any other, and the type check one the code names.
- `Secrets.get(key)` answers an `Option` of a `Redacted` value. `set`, `remove` and `changes` complete it. Each fails with Matter's word when the store can't answer.
- Matter keeps each secret in a file only the person's account can read, not encrypted. A secret never goes into state, the log or a tool's answer.
- `Setting.secret` shows **Set…** when empty and **Saved** with **Replace…** once stored. Both buttons open Matter's secret card. No window reads the value. An agent asks the person for one with `matter_secret_request`.

#### Setup needs

- `Setting.secret`'s `required: true` holds every allowed action while the secret is empty, and `required: ["action-id"]` holds those declared actions.
- The build records `required` on the setting row, and refuses an action `quark.json` doesn't declare. Matter derives these needs as it starts and after each change to the store, and keeps them while the quark is stopped. Set up opens the secret's row.
- `Setup.needs([{ page, label, detail?, holds? }])` says what only the running quark knows is missing. It replaces the last, holds every action without `holds`, and goes with the run. A need set up in a row names the setting in place of `page`, as `Settings.get` takes it (`{ setting: settings.server, label }`): Set up opens the quark's Settings tab with that row in view and marked, as a search's pick is, and `matter_quarks` tells an agent the same place (`placeOf`, `src/sdk/setup.ts`).
- `Setup.needs` succeeds once main has handled it. A report of the wrong shape fails `INVALID_INPUT`. What the quark says joins the needs Matter derives: it never replaces them (`src/quark-host/quark-host.ts`).
- A report holds 20 needs at most: a trimmed `label` of 120 code points, a `detail` of 500, and 1–10 `holds` (`src/sdk/setup.ts`). Each `page`, setting and held action is one the quark declares. A report naming another is dropped, the last stays, and the quark's Log says why.
- A held action can't be newly allowed. Grants stay as the person left them.

### Quick answers

From `src/sdk/backend/services.ts`:

```ts
static readonly run = <S extends Wire>(request: {
  readonly prompt: string;
  readonly output: S;
  readonly purpose: string;
}): Effect.Effect<S["Type"], GenerateFailure, Generate> =>
```

`Generate.run` answers one value of `output`'s shape from the person's quick answers model, with no tools or conversation. `purpose` says why, for the person. Settings → Providers chooses the model and a fallback, used only after `GENERATE_UNAVAILABLE` or `GENERATE_LIMITED`. Left on Automatic, the model is the engine's own small one where it names one (Claude's Haiku), else the engine's default model at its lowest effort: never another provider's.

It fails only as `GenerateFailure`, each failure its own class: a method that passes its failure on declares `errors: [...GenerateFailure.members]`. A request past a bound is refused before it leaves the quark.

| `QUICK_ANSWER_LIMITS` (`src/sdk/quick-answer.ts`) | Value | Past it |
| --- | --- | --- |
| Running per installation, and `waiting` | 1, and 3 | `GENERATE_BUSY` |
| `promptCodePoints` | 32,000 | `GENERATE_TOO_LARGE` |
| `schemaBytes`, `output` as JSON Schema | 16 KB | `GENERATE_TOO_LARGE` |
| `purposeCodePoints` | 200 | `GENERATE_TOO_LARGE` |
| `seconds`, from when the run starts | 90, so the last of three waiting can wait 4.5 minutes | `GENERATE_TIMED_OUT` |

`GENERATE_UNAVAILABLE` says which of two things the person can do, in its `reason` and its guidance:

| `reason` | When | Its guidance |
| --- | --- | --- |
| `signed-out` | No agent is chosen, or the one asked is signed out | Sign in to an agent in Settings → Providers |
| `failed` | It couldn't start or be asked; Matter's log says why | Try again |

An answer that doesn't decode is `GENERATE_UNREADABLE`. `GENERATE_LIMITED` carries `resetsAt`, when the account's limit resets, where the upstream says (`src/sdk/failures.ts`).

```ts
static readonly nameFor = (thing: { kind: string; from: string; purpose: string }): Effect.Effect<string, GenerateFailure, Generate> =>
```

`Generate.nameFor({ kind, from, purpose })` names one thing (`kind`: "thread", "terminal") from `from`, the words that say what it is, by the same model: one prompt and one rule for every quark (`src/sdk/naming.ts`). The name is its first line in plain words, without code marks, wrapping quotes, markdown marks or a closing full stop, at most `NAME_MAX` (64) code points, cut at a word where one ends in reach. An answer with no name in it fails `GENERATE_UNREADABLE`. A row offers it to the person through `useRename` ([UI composition](#ui-composition)).

## The window

### Views and routes

From `templates/examples/views/ui/views.ts` and `ui/index.tsx`:

```tsx
export const views = defineViews({
  list: { title: "Reading list", params: Schema.Struct({}) },
  entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }) },
});
// …
function Entry({ params }: PlaceProps<typeof views, "entry">) {
  const navigate = useNavigate<typeof views>();
  const live = useLive(readingService.state);
  const entry = live.entries.find((item) => item.id === params.id);
  // The window's tab, its title bar and agents read it as the entry it shows.
  useWindowName(entry?.title);
  const back = (
    <Button size="sm" variant="ghost" onClick={() => navigate("list", {})}>
      All entries
    </Button>
  );
  if (!entry) return <ListState>That entry is gone. {back}</ListState>;
  return (
    <article className="reading-entry">
      {back}
      <h1>{entry.title}</h1>
      <p>{entry.note}</p>
    </article>
  );
}

export default defineUi({
  views,
  components: { list: List, entry: Entry },
});
```

A view is a place in a quark's window, and its params say which exact place. A window with one screen has one place, `main` by convention: `defineViews({ main: { title, params: Schema.Struct({}) } })` and `defineUi({ views, components: { main: View } })`. A quark without a window has no place in its views: it passes `defineUi` `views` and `components` only for its cards and gluon kinds (`templates/examples/tools`, whose tool's card is a view), beside `settingsPages`, `backgrounds` and a `Controller` as it has them.

- **Matter is the router.** It saves each window's place and draws that view's component with its params. A place is `{ computer, view, params }`: Matter stamps the computer whose quark the window shows and keeps it with the place, and the view never sees it; every hook in the window, its states, calls, files, conversations and held gluons, works on that computer. What only that computer's desktop does (a chooser, `openPath`, `showInFolder`, a web surface) fails or says so from another computer's Matter, as from a phone's browser. A component moves its window only with `useNavigate()`'s function, and `useOpen()`'s brings the person to a place in another of the quark's windows: the one way to navigate and open, which follows the `On` it is drawn in (below). A place's params are what JSON writes, 4096 characters of it at most (`PLACE_PARAMS_MOST`, `src/renderer/window-requests.ts`), since every open window's place is saved: `navigate`, `open` and `Windows.open` refuse more with `INVALID_PARAMS`, so a view keeps an ID there and the rest in its quark's state.
- **`open(view, params, { mini: true })`** makes that window the small one floating above the others, one at a time, in every layout; the person moves or closes it, and another placement gives it back to the layout. A page its view draws (`WebSurface`) moves there and back without loading again. **`close()`** closes the component's own window, and a page it showed goes back to the place that asked for it before: a mini player's way back to its tab. Both are absent from what changes outside Matter's window: there `open` moves the component's own place, and `close` is undefined.
- **One schema.** The params' `Schema.Struct` types the components. The build writes it, as JSON Schema, into the manifest's `views`, which agents' `matter_window_open` is checked against and `matter_windows` reports in short: each param's name and type, without descriptions or limits, which a refused open gives. `defineViews` gives back frozen refs, each carrying its `name`, which `tool.card`, a command's `open` and `Windows.open` take.
- **Views are places, not tools.** The quark's guides and its tools' descriptions tell agents how to read what each place shows.
- **The build reads `ui/views.ts` alone**, never running `ui/index.tsx`. It imports only Effect's modules, `@matter/sdk/window` and the quark's files. A window given other views doesn't load.
- **A window starts** at the first place `ui/views.ts` declares (a card or a gluon kind before it doesn't count), with no params, so that view's params are all optional: the build refuses one that needs any, with the words `defineUi` says it in. A saved place that no longer fits shows as a problem with a way back. A place whose item is gone, such as a deleted page, stays chosen: its component says so, as the views example's `Entry` does, and opens no other in its place.
- **A component stays mounted** while only the params change, so drafts and focus survive. Another view unmounts it, and a React `key` of the quark's own starts one fresh.
- **A `layout`** is what the places share, such as a `SidebarLayout`, given once: `defineUi({ views, components, layout })`. It gets `{ client, place, children }` (`LayoutProps<typeof views>`): the `client` a view gets, the window's place, `{ view, params }` typed by the view, and the view drawn at it. It stays mounted while the view inside it changes, so its scroll and what is typed in it survive; `useNavigate` works in it. Without one, each view draws its own.
- **Each window** has an ID: `quark:<id>`, `quark:<id>#2`, and on.
- **`useWindowName(name)`** names the window after its place, for its tab, its title bar and `matter_windows`, while it shows the place it was named at. Name only the place: Matter puts the quark's name before it ("Terminal · Home 2"). It keeps the name's first 256 characters (`WINDOW_NAME_MAX`, `src/renderer/window-places.ts`), whole in the window's label and for agents; layout cuts the displayed title only when its header runs out of room. A name equal to the quark's shows the quark's alone, and a part of it (between " · ") that repeats the quark's name or an earlier part is left out. Every separator has the same space around it. A displayed title is cut once, at its end.
- **Outside Matter's window**, as in a quark's tests, the place is the component's own: `useNavigate()`'s and `useOpen()`'s functions both move it.
- **`parent`** gives a view a back arrow to a view that needs no params. In the hand, where a window has a list (`SidebarLayout`) and the parent is the first view, Back goes to the list.
- **`oneWindow: true`** gives a view one window: an `open` of it at other params, the backend's, an agent's or the palette's, moves the window that shows it there and brings it forward, and opens one only when none does. Terminal's terminals view is one: every terminal opened arrives in the one window.
- A view's name is lowercase words joined by `-`, 64 at most (`VIEW_NAME`, `src/sdk/views.ts`), and its title 60.

### Across computers

With several computers connected, a quark's window can read and act on each computer that runs the same quark at the same source (the same installation; from Git the same address, folder, commit and tree; a quark that comes with Matter while both computers' copies are its current package, by the package's hash; a folder never). With one computer, nothing here shows or asks anything.

```tsx
function Threads() {
  const everywhere = useEverywhere(threadsService.threads); // in the page's order of computers
  return (
    <OnEach of={everywhere}>{({ value }) => <ComputerThreads threads={value} />}</OnEach>
  );
}
/** One computer's threads: what it does is that computer's, from the hooks inside. */
function ComputerThreads({ threads }: { threads: readonly Thread[] }) {
  const navigate = useNavigate<typeof views>(); // on the block's computer; the window's own for its own
  return threads.map((thread) => (
    <button key={thread.id} onClick={() => navigate("thread", { id: thread.id })}>
      {thread.title}
    </button>
  ));
}
```

A list that mixes computers' things in one order (one selection across them) draws each under `<On on={on}>`, keyed by `on` and its ID, as IDs collide across computers.

- **`useEverywhere(ref)`** answers one entry per computer whose run of the quark the page has reached, in the page's order of computers, the same in every window (its own computer first where it has one), so opening another computer's thing moves no entry: `{ on, name, icon, own, read }`, `icon` being the kind the computer's person picked for it (`server`, `cloud`, `linux`, `desktop`, `laptop`, `mac-mini`, `mac-studio`), else its system's, `read` being `{ state: "ready", value }`, `{ state: "reading" }` or `{ state: "failed", problem }`, so "nothing there" never shows before a computer answered. A computer has no entry while its run there isn't bound yet or has lost its state, the window's own included; the window's head says which (below), and the quark asks `useUnreached()`. **A computer away keeps its entry at its last read**, the window's own or another, as a window keeps its last drawing (reading still where it never answered): it is in `useUnreached()`, and under its `On` `useComputer().reached` is false. Draw its rows quiet and offer no act there (no New, send, drag, rename or delete) while it is: what it last said may be hours old, a thread that reads as working may be done and a row may be gone, and a call from them fails as any call to an away computer does, nothing queued. Back, the same entry reads on, its last value standing until the new one; its quark started again meanwhile is a new run, which reads anew. Nothing of it is stored: the page loaded again knows only what it reaches. One removed, turned off, cleared from this device while away, that no longer lets this one in, or at whose address another Matter release or another computer answers keeps no entry (the window's own does, with the status badge in its head), nor one whose quark is at another version. `own` is true on the window's own computer's entry, the one its place names (the thread it shows, the row that is current), and false on the others; while the window's own run has no entry none is `own`: find the window's things by `own`, never by position. `on` names that computer's installation of the quark for the page's life: the same before and after the quark starts again there or its computer comes back, comparable, worth nothing once stored, so what is keyed by it (a remembered pick, a notice about that computer) keeps naming that computer's quark. While a view reads everywhere, Matter holds each other computer's run as on screen too, so its quark's work and pollers run there: that is the cost. Each computer's state is followed once, however many read it.
- **`<On on={on}>`** draws its children on that computer: every hook of the kit inside (`useLive`, `useRead`, `useCall`, `useLastingCall`, a follow, `useNavigate`, `useOpen`, `useComputer`, `useHere`) and the conversation's parts work there, so a row is the row's own component, unchanged. A function passed down from above an `On` (a `navigate` taken there, a wrapper around one) acts on the window's computer: take it from the hook inside. `client`, a place's prop, is the window's computer's too, inside an `On` as outside it: a chooser or a file it asks is that computer's. IDs collide across computers: key every row, pick and selection with `on`, and keep nothing in a place's own state that names one computer's thing across a change of computer. Its computer away, an `On` draws its children on, over what was last read there. An `on` the window has no entry for (its quark between runs or gone, or a computer that keeps none) draws Matter's one quiet line in its place, "Can't reach Studio now.", and its children once it is reached again; a new run there draws them anew, as nothing the run before answered is the new one's. What was typed under it is gone once it is back, as in a block of `OnEach` that left: keep what must outlast a blip in a state above the `On`, or send it with `useLastingCall`.
- **`<OnEach of={everywhere} level? beside?>{(computer) => …}</OnEach>`** draws what `useEverywhere` answered one block per computer, in its order, each under `On`, the function given a ready computer's `{ on, name, icon, own, named, value }`, `named` saying whether this list names its computers (the rule below), so a row can say its computer only where the list doesn't. Each block is keyed by its `on`, so a computer coming or going never mounts another's again (a form being typed there, a call under way). Wherever a computer other than the window's own is listed, a sole one too while the window's own is away, each block is under its computer's icon and name, a heading of `level` (2 by default) in Matter's one look, the list's own text with a hairline to the row's end, inset by the quark's `--matter-computer-inset` (set it to its rows' inset); the window's own alone has nothing added. `beside`, given the same ready computer and drawn in its scope, is what its block puts on its name line: at the line's end, over the rule, which isn't drawn under it, taking no room, so its coming and going moves nothing under a pointer (a drop target); where no name is drawn, neither is it. A computer still reading shows Matter's waiting line, never an empty list, and one that couldn't be read says why. Another computer that is away has "Can't reach Studio now." under its name, once, over its block as last read (alone, where it never answered), so a quark draws no heading or line of its own for it; the window's own has Matter's status badge in its head instead. Search, the list's head, what a row does and a ready computer's empty state stay the quark's.
- **Opening a thing on another computer** inside its `On`: `useNavigate` brings forward the window of that computer's quark that already shows the place (for a `oneWindow` view, its one window, at the new params); otherwise this window shows it there, its computer and place saved together, and its title names the computer. Its computer away, the place draws over what was read there in this run of the page; where it reads a state (`useLive`) never read there, the whole place waits, and Matter says in its stead when it opens, with the way back. Read above the window's frame only the states every place shares, and the rest inside it, below `SidebarLayout`, so the list stays. `useOpen` brings forward such a window too, or else opens a new one there. A card or a gluon has no place of its own: `useNavigate` and `useOpen` refuse there, `useWindowName` names nothing and a held `AgentConversation` keeps no place of the window that holds it; a gluon opens its owner's window with its `open` prop. Matter's slot says all this, and the computer it lives on, through `@matter/ui/host`, the one copy the page and every quark's bundle read. A window that changes computer keeps its mounted code only at the same source and only while one of its views reads everywhere; otherwise it draws afresh (see `SidebarLayout`).
- **`useComputer()`** is the computer the scope's quark runs on, `{ on, name, icon, here, reached }`: inside an `On` that one, outside it the window's own, in a card or a gluon the computer it lives on, wherever it is held; `undefined` where nothing says. `reached` says whether the page reaches that computer's run of the quark now: false while its computer is away or its quark there between runs, true again once it is back, as it changes; absent where no page says (a test's port alone), so test `reached === false`. An act that needs its computer (a New, a Commit) is off while it is false. It reads the page's runs, never a quark's state, so it holds no other computer's run on screen: a part that only names its computer, keys something by its `on` or asks whether it is reached uses it, never `useEverywhere`.
- **`<ComputerMark computer={…} />`** (`@matter/ui`) draws a computer's icon alone at a row's size, its name as its accessible name and tooltip, for a row that doesn't write the computer's name: give it what `useComputer()` or an entry of `useEverywhere` says.
- **`useUnreached()`** answers every computer that may hold the quark's things and isn't reached now, `readonly { on, name }[]`, in the roster's order, as `useEverywhere`'s entries are: each the window's head names at its source (below), its quark there not ready or its computer away, the window's own when it is the one away, and also one on its way, or away since before it answered, whose quarks, as its Matter said them in this run or else as the device kept them (by the quark's ID), have it; one whose quarks the device knows nothing of isn't named. It comes from the same list as the head's line, of which it is a superset. One that went away in this run has its entry in `useEverywhere` too; one not reached in it has none, so a list finds which by `on`. "None anywhere" holds only when every entry of `useEverywhere` has answered and `useUnreached()` is empty. It reads no state.
- **`useHere()`** says whether the person looking is at the computer the scope's quark runs on (Matter's own window of it), outside an `On` the window's own; in a card or a gluon, the computer it lives on, wherever it is held (another quark's window, Matter's conversation, a phone's page); where nothing says, false: for what a view shows, such as an editor's or a file manager's button or a `localhost` link. It is never a guard: the quark's act still runs there for an agent.
- **`<RunOn draft?>`** (`@matter/ui`), placed where the person makes something, names the window's computer and lists the others at the same source that are reached now, each with its icon. Choosing one shows this view there with no params (what it had picked here is that computer's to ask again) and moves the unsent words and quotes of the `NewConversation` box named `draft` into that computer's, after what it holds; its files stay, and Matter says so. The window's own computer is the one named, whether its run is bound or away. It can't change while that box's message is on its way, its first send included, and draws nothing with one computer or on a view that needs params.
- **Choosers everywhere.** `client.pickDirectory`, `client.pickFile` and `client.pickSaveFile` work wherever the person is: where they aren't at the quark's computer, Matter draws its own chooser of that computer's folders, titled with its name, and answers the path or null as the system's does. `client.pathOf` answers null for a file dropped on a window whose person isn't at its computer, so a device's path never goes to another computer. `client.placeFile(file)` is the path for the backend wherever the person is: at the quark's computer the dropped file's own, and no bytes move; anywhere else, or for a file with no path (a pasted picture), the path of a new copy sent to that computer (`matter.files.receive`), at `<home>/received/<id>/<name>`, which is kept until the person removes it. A file over 32 MB rejects `FILE_TOO_LARGE`, a computer away `COMPUTER_UNREACHABLE` and a folder `NOT_A_FILE`, each in words naming that computer. `client.openPath` shows the file inside Matter's page there, from where its computer serves it: a picture large, a PDF, a video, sound, text or HTML in a frame, anything else by its name and size, with Save a copy into the person's Downloads folder in Matter's window (a phone can't save one). While that computer isn't reachable, the sheet says so. `client.showInFolder` opens Matter's chooser at the file's folder, the file marked, with Copy path. Both resolve as they show, on a phone too. Saving there, Matter's chooser lists the folder's files beside a name field filled with `suggestedName`, asks once before it answers a file that is already there, and answers that path on the quark's computer, where the backend writes the file.
- **The window's head** of a view that reads everywhere shows a quiet status badge, in the same words in every quark, for what it can't read: a computer whose quark is another version (with Open, which opens that computer's own window of it, while it has one), isn't ready (with Reload for a state that was lost), or that is away or updating, as its row in Settings → Connections says it.

#### Opening a place from the backend

From `templates/examples/views/src/index.ts`:

```ts
implement(readingService, { state, open: ({ id }) => Windows.open(views.entry, { id }) }),
```

`Windows.open(view, params)` resolves once a window shows the place: the one already there, the view's one window moved there (`oneWindow`), or a new one. The person's call moves their focus to it, and an agent's doesn't; an agent's call of Matter's shows the window under it, where the person on another device opens it at its place (`opened` on the call's `AgentEntry`). A call that ends before the window shows fails it `OPEN_OUTSIDE_CALL` (`src/quark-host/process-natives.ts`); used after its call has answered, it dies (`src/quark-host/call-life.ts`).

| Rule | When broken |
| --- | --- |
| Only within a call | `OnlyInACall` at compile; `OPEN_OUTSIDE_CALL` |
| Only the quark's own windows | Can't be expressed: main stamps the quark |
| The view and params fit the running package | `UNKNOWN_VIEW`, `INVALID_PARAMS` |
| The quark has a window | `NO_WINDOW` |

### Calling from the window

From `templates/quark/ui/index.tsx`:

```tsx
const items = useLive(List.state, (list) => list.items);
const adding = useCall(List.add);
// …
  <Button size="sm" type="submit" busy={adding.busy} disabled={!title.trim()}>
    Add
  </Button>
</form>
<ProblemNotice problem={adding.problem} />
```

State always exists, so `useLive` has it. A method can wait and fail, so `useCall` and `useRead` say so. A window imports `src/service.ts`, never `src/index.ts`, and calls only its own quark's methods.

| Rule | When broken |
| --- | --- |
| From another quark's contract, a window imports only types (`import type`): its schemas and other values stay in the backend | `WINDOW_IMPORTS_CONTRACT` (`src/sdk/build/contract-owners.ts`) |
| A window imports no Node module, directly or through a package | `QUARK_WINDOW_NODE_IMPORT`, naming the chain of imports (`src/sdk/build/window-imports.ts`) |
| A window's own files import nothing from `@matter/ui/host` | `QUARK_WINDOW_HOST_IMPORT`, naming the chain, with `useSidebar` and `useAgentConversation` as the way in; `matter-quark check` refuses `@matter/ui/host` in a quark's tests and the files they import (`TS90009`), and points to `@matter/testing` |

| Hook | What it gives |
| --- | --- |
| `useLive(ref, select?)` | The state now, read-only. Until the first value it suspends, and its place draws Matter's wait (`Suspense fallback={wait}`, `src/renderer/quark-runtime.tsx`): nothing until the wait has lasted 400 ms (Matter's timing rule), then the waiting line, "Starting <quark>" with Matter's dots, in a window or settings page, and nothing in a card, a gluon or the Controller. Once its [watch](glossary.md#watch) is lost it throws, and Matter draws the quark as stopped updating, with Reload. It redraws when the [pick](glossary.md#pick) changes |
| `useCall(ref, { latest? })` | `{ run, busy, problem }`; `run` resolves its own `Ran<O, E>` outcome and never rejects. `busy` and `problem` describe the latest run. Unmount interrupts it. |
| `useLastingCall(ref)` | A function `(input) => Promise<Lasted<O, E>>` for the computer's quark the part is drawn for (the `<On>` around it, else the window's), bound to its `on`, not to a run: the same function for the page's life for that `on` and method. Each call goes to the run there is now. A save made while its computer is away, or its quark between runs, goes when it is back; one Matter refuses as surely not run for now (its computer found away, the quark restarting or started again since) waits for the next change and goes again: the author never sees those, and the kit sends nothing twice. It answers by `outcome`: `"answered"` with `ok` (done, or with `problem` the method's own declared failure); `"notRun"` with Matter's `problem` when it surely didn't run and waiting won't change that (Matter refused it: its input, an allowed action off, a method it doesn't have; or it can't go from this page: its computer removed here, the quark there removed, or at another revision than when the call was made): show it and offer to send again, as for the method's own failure; `"unknown"` with Matter's `problem` when it may have run (cut under way, the quark stopped under it, past its time, the socket gone after it left, a failure out of its handler): check what the run holds before sending the same again, or send only what is safe twice. A call waits in the page's memory and ends with the page; it goes whenever its computer is next there, so it is for what should still happen then (a save), never for a press. A computer that no longer lets this device in keeps it waiting until the page ends. What waits, how it merges and what is safe twice stay the quark's queue's. |
| `useRead(ref, input)` | A read shared by every component reading the same input, whatever the order of its keys, and let go once no drawn view reads it: what it runs is ended then, and the next view reads anew, the answer before as `last` while it loads. A method's read begun by a draw React threw away (as it does each time a state the view waits on arrives) is kept about two seconds, its call under way or its answer, so the next draw finds it instead of asking the quark again. `idle` while `input` is `undefined`, then `loading`, `ready` or `failed`. While a read loads, or after it failed, `last` holds what the read before it gave. `again()` reads once more. A method without input is `useRead(ref)`. A state with an input is read the same way and stays live: its work runs from the first reader of an input until shortly after the last has gone; a view that leaves and comes back at once keeps it; its failure is drawn here and never offers Reload, and `again()` opens it anew |
| `useSetting(ref)` | `[value, set]` |
| `useCommand(ref, handler)` | A window command's handler |

`run` resolves `{ ok: true, value }`, `{ ok: false, problem }`, or `{ ok: false, reason }`. `reason` is `busy` when another run already exists, or `interrupted` when a later run replaces it or the component leaves. A second run starts nothing by default. Set `latest: true` to replace the running call with the newest input.

`problem` is one of the method's `errors`, a `MatterFailure`, or `UNEXPECTED` for a bug. `@matter/ui`'s `Button busy` and `ProblemNotice` draw them. A busy `Button` is `aria-busy`, ignores presses and keeps its focus, which a disabled one would lose. `Button icon={…}` draws a glyph before its label; with no label it is a quiet square of its size (28 px, `sm` 24, `xs` 20), named by its `aria-label`: no border or face, a tint under the pointer and the ring on keyboard focus, as a head's, a foot's or a row's end's icons are. Put it in a `Tooltip` naming it. `ProblemNotice` draws nothing for `undefined`.

### UI composition

From `templates/examples/agents/ui/index.tsx`:

```tsx
function View({ client }: QuarkViewProps) {
  // The backend gets the agent before its conversation draws.
  const opened = useRead(Desk.open);
  if (opened.kind === "ready")
    return (
      <div className="desk">
        <AgentConversation
          agent={DESK}
          onOpenLink={(url) => client.openExternal(url)}
// …
        />
      </div>
    );
// …
  return <ListState tone="loading">Opening Desk…</ListState>;
}
```

Each component Matter draws of a quark but a background gets `client` (`QuarkViewProps`, `QuarkClient`, `src/sdk/contracts.ts`, both types of `@matter/sdk/window`): a window's view and places, settings pages, the Controller, cards and gluons. It offers `openExternal`, the person's files (`pickFile`, `pickDirectory`, `pickSaveFile`, `pathOf`, `placeFile`, `fileUrl`, `openPath`, `showInFolder`), `openSettings` and `handToDraft`. `pickSaveFile` confirms before answering a path that already exists on every system (Electron's `showOverwriteConfirmation` on Linux, native on macOS and Windows, and Matter's own chooser elsewhere). `openExternal` resolves once the browser has the address, and rejects one that isn't `http:` or `https:` or carries a user name or password (`webUrl`, `src/contract/web-url.ts`), except an editor's link to another computer's folder over SSH, in exactly these shapes (VS Code's family's `vscode-remote/ssh-remote+…`, Zed's `zed://ssh/…`, JetBrains Gateway's `jetbrains://gateway/ssh/environment?h=…`; `editorLink`), which opens in that editor on the computer the window is on. A paired browser opens web addresses alone. A chooser that can't open (on Linux, the desktop's file-chooser portal refusing) rejects with `CHOOSER_UNAVAILABLE`, its message, and guidance where it has some, for the window to show (`src/server/choosers.ts`): `problemOf(error)` from `@matter/sdk` turns any rejection of the client into what `ProblemNotice` takes, its code kept (a plain object reads as its string `message`, with its `code` and `guidance`; one with no words, as "That didn't work."); one that opens waits as long as the person does. Where the person isn't at the quark's computer (Matter's phone app, another computer's Matter), `pickDirectory` and `pickFile` are Matter's own chooser of that computer's folders, `pickSaveFile` is that chooser with a name field, answering the path there for the backend to write, `openPath` shows the file in a sheet inside Matter's page, `showInFolder` shows the chooser at the file's folder, `pathOf` answers null and `placeFile` sends a copy (Across computers).

A card drawn in another client gets a client that opens links through the host. Its pickers, `placeFile`, `openPath`, `showInFolder` and `handToDraft` fail `NOT_IN_MATTER`, `openSettings` does nothing, `pathOf` answers `null` and `fileUrl` answers its path unchanged (`outsideClient`, `src/sdk/card-app.tsx`). `@matter/ui`'s components follow the person's theme.

Draw Matter's glyphs with `Icon` from `@matter/ui`, named by its exported `IconName` (the registry stays Matter's). Draw a quark's own glyph through `IconFrame`, passing only its paths as children. Both take `className` for size and colour (14 px and the text's colour by default), and `label` for a glyph that stands alone; beside words, omit it. The frame owns the 24-unit grid, 2-unit stroke and round caps and joins. A quark's Marketplace `icon.svg` stays its own.

A choice of one of several is `MenuField`; of two or three shown at once, `Segmented`; on or off, `Switch`. The check and build refuse a raw JSX `<select>` in the quark's own source (tests apart). What can be done to a thing (a row, a tab, a pane) is its `ActionMenu`, opened by a right click on it, by its "…" and by the keyboard.

**Layout parts from `@matter/ui`:**

| Part | What it does |
| --- | --- |
| `SidebarLayout({ sidebar, rail?, width?, endPanel?, endPanelLabel?, endPanelIcon?, endPanelWidth? })` | Navigation before the main area, an inspector after it ([below](#sidebarlayout)). `endPanel` needs `endPanelLabel`, its region's name for assistive technology ("Page controls"). `endPanelIcon`, an `IconName`, is the glyph the item's head has for it in the hand (a log's, a review's), `endPanel` where none is given; the desk's title row keeps its own. Widths default to 180 and 280 px |
| `SearchField({ label, placeholder?, value, onValue, variant?, ref?, ...input })` | Matter's one search box: a magnifier, the field, a clear button once something is typed. `label` names it; `placeholder` defaults to that label. Escape empties a field that holds something before anything else hears the key; `ref` reaches the input; its other props pass through. `variant="quiet"`, at a sidebar's head, is the magnifier and the word with no box until pointed at, focused or holding text |
| `MenuField({ label, value, options, size?, disabled?, id?, "aria-describedby"?, className?, onChange, onPreview? })` | One of a few, or many, `options` (`{ value, label, description?, disabled?, group?, look?, face? }`) in Matter's own menu: its value on a button, the options in a popover that opens toward the side with room and stays inside the window. `size` is `sm` or `xs`, or omitted for regular, with the same heights as `Button`. The menu fits its longest option and is at least as wide as the button, capped by the window, scrolling for a long list. A disabled option stays visible and is passed over by the keys and previews. `id` ties a visible label to the button, `aria-describedby` ties its hint, and `className` styles its wrapper. `group` lists an option under that heading with the ones beside it that share it, `look` draws the choice as itself before its name (a theme's colours), `face` sets its name in a font family. Arrows, Home, End and typed letters move; Enter or Space picks; Escape or Tab closes with the focus back on the button. `onPreview` hears each option the pointer or the focus reaches, and `undefined` when the pointer leaves or the menu closes; a pick calls `onChange` first. On a phone it is a sheet headed by `label`, with a search over more than 12 options |
| `SettingsCard({ title?, children })`, `SettingRow({ name, icon?, description?, note?, found?, stacked?, children })`, `SettingsAdvanced({ reveal?, children })` | A settings page that reads as Matter's: rows on a card, each its name (with an optional `icon`) and its control on one line, stacking alike below 22rem, in one bounded column. In a phone's Settings the name and the control share a line a thumb high, the description runs under both, a control with no room beside the name goes under it, and a menu shows as its value and a chevron. `stacked` is for a control that always needs the full row, such as a text area. `description` is one short line under the name saying what changes for the person. `note` is what the person must know now, under the row (a failure, a value that can’t be read). Rarely changed rows go under `SettingsAdvanced`, a plain fold at the page’s end outside its cards |
| `useActionMenu({ disabled? })`, `ActionMenu({ menu, label, name?, detail?, groups })` | What can be done to a thing, in Matter's own menu (`src/ui/action-menu.tsx`; its entries' types are `MenuAction`, `MenuChoice`, `MenuSubmenu`, `MenuEntry` and `MenuGroups`, plain, or signed as `MenuAction<{ icon: IconName }>`). Spread `target` on the thing and `button` on its "…" where it has one, and draw `ActionMenu` beside them with the same `menu`; `open` says whether it is open. A right click on the thing opens it at the pointer (a text field in it keeps its own), the button under itself, and the Menu key or Shift+F10 on the focused thing under its button, its first action lit. `groups` are arrays of entries with a hairline between each two (an empty one draws nothing): an action `{ label, onSelect, id?, icon?, detail?, danger?, disabled?, busy?, pressed?, keys? }`, a one-of choice `{ kind: "choice", label, checked, onSelect }` or a submenu `{ kind: "submenu", label, icon?, groups, onOpen? }`. In one menu every action has an `icon` (an `IconName`, drawn faint at the row's start) or none has: a mixed menu doesn't compile. `detail` is a quieter second line; `disabled` greys an entry and the keys pass it, and a string says why in that line's place. `busy` says the act itself is under way, with Matter's dots after its words, and a press on it does nothing: a page that only reads says nothing by it (its act is off, or as last read). `id` is what any entry is while its words change ("Run", then "Stop"), so the focus and an open submenu stay its own (its label where it gives none; unique in the menu); `pressed`, `true` or `false`, makes it a toggle, checked while `true`. A submenu's `onOpen` runs each time it opens, to start a read its `groups` then show, a row that is off saying so meanwhile ("Looking for apps…"). `keys` is the quark's window command doing the same, whose keys (the person's own) show at the row's end; `useCommandKeys(command)` gives the same keys for a control's `Tooltip` `shortcut`. Arrows, Home, End and typed letters move, Enter or Space chooses, → opens a submenu and ← closes it; a submenu opens as the pointer rests on its row and stays while the pointer heads for it. The menu is drawn over the window's pages and stays inside the window; a choice (closing it before `onSelect` runs), Escape, Tab, a press or a scroll outside and the window losing the focus close it, the focus back where it was but after a press elsewhere. `disabled` closes it and keeps it shut. On a phone it is a sheet that rises from the page's foot, opened by the button and by a finger held on the thing (`target`), what removes something last and a submenu unfolding under its row; `name`, the thing's own, and `detail`, one quiet line, head that sheet, and neither a scroll nor the keyboard resizing the page closes it |
| `usePopoverMenu(disabled?)` | The same keys and placing as `MenuField`'s for a quark's own popover that is neither a value nor a menu of actions, such as a menu of models to pick several from: `{ open, setOpen, wrap, trigger, close, onKeyDown }`. `wrap` goes on what holds the button (`trigger`) and the menu, a `.matter-menu` drawn while `open`, whose items are `role` `menuitem`, `option`, `menuitemradio` or `menuitemcheckbox`; `onKeyDown` on the menu moves through them as `MenuField`'s. Disabled items are passed over: opening, the chosen item, or else the first that can be picked, takes the focus; a press outside, Escape or Tab closes it, and `close()` (after a pick) gives the focus back to the button (`src/ui/menu.tsx`) |
| `usePopover(parts, open, close, escaped?)` | What any popover of the quark's own closes by: a press outside `parts` (refs to it and what opened it) calls `close`, and Escape, when nothing opened over it since, `escaped` (`src/ui/popover.ts`) |
| `Tooltip({ label, shortcut?: { label, keys }, side?, children })` | Names one control on hover and keyboard focus; `shortcut.label` prints its keys and `shortcut.keys` sets `aria-keyshortcuts`. It opens under the control, or on `side` (`top`, `right`, `bottom`, `left`), on the opposite side where that has no room, and inside the window: on a vertical toolbar, `left` or `right` keeps it off the next button. It goes on a press, a key, or a scroll that moves its control, and stays while something else scrolls (a log streaming beside it). The child keeps its handlers and ref; the visual label is hidden from assistive technology |
| `WindowActions({ actions?, lead?, more? })` | The view's acts, said once: `lead` a `WindowLead`, the others `MenuAction`s (A window's acts, below) |
| `WindowDock({ label, children?, lead? })` | What the person reaches for most on a compact page, at its foot; elsewhere nothing (A page's dock, below) |
| `CopyButton({ text, label, disabled? })` | Matter's Copy: a small glyph button named `label` that puts `text` on the clipboard, then shows a tick and reads Copied for a moment. `text` is a string, or a function answering one, awaited at the press (a terminal's output asked for then); `disabled` turns it off, as `Button`'s does. Where the text can't be had, the browser refuses the copy or has no clipboard (a phone's page may), a line beside it says to select the text and copy it, until the next press: keep `text` selectable where you show it |
| `useRename({ name, label, rename, nameByAgent, focusBack?, className? })` | Renaming a row's thing by hand or by the agent, the same in every quark (`src/ui/rename.tsx`). `entries` are its menu's two items, in order: **Rename…** shows `field` (`RenameField`) in the name's place, where Enter or leaving keeps what was typed, Escape the old name, and an empty or unchanged one asks nothing; **Generate name** asks `nameByAgent` and keeps its answer with `rename`, reading **Naming…** and disabled while it runs. While `naming`, give the name the class `matter-naming`, which draws it quieter. The answer is kept only if nothing renamed the thing since the ask: no rename by hand or new ask in this control, and the name still the one asked about; otherwise it is dropped. When the agent can't, the name stays and `problem` is its failure, for a `ProblemNotice` where the person asked. `nameByAgent` is a `latest` `useCall`'s `run` of a backend method that gathers the thing's words and answers `Generate.nameFor` ([Quick answers](#quick-answers)) |
| `Working({ label? })` | Work under way: three dots stepping a few times a second while it shows, still under reduced motion, the same sign a conversation shows. It is a status, named "Working" or `label` ("Syncing") |
| `useWindowKeys(onKey)` | Each key pressed while its window is the person's, none typed into a field, none something nearer took (`preventDefault`), and no Escape an open dialog or menu takes. Modified keys reach it too: check `ctrlKey`, `metaKey` and `altKey` where only a plain key should act |
| `useAsking(card)` | Says `card`, an element of a card that waits for the person's answer (a proposal, an approval, a question; not a notice or a status), asks them where it is drawn. The first time they can answer it there (drawn, not hidden or under a dialog, its window in sight) it has arrived: a page an agent showed, opened full size, goes back to its reply and the person's keys go to the card. Once per card element: key the card by what it asks, so a new ask is a new card. Matter's own asks in a conversation go through the same rule (`src/ui/asking.ts`) |
| `useWindowInSight()` | Whether the person can see the window drawing this view, including a gluon's holder: false while it is minimized, behind another tab of its pane, overlapped by a window in front of it, or under the first open, as Matter's own waiting card reads it (`windowView`, `src/renderer/window-view.ts`). This is the containing window's visibility, not whether the owner has another window or gluon on screen. Work only a person reading needs can pause while it is false. Outside Matter's window it is `true` |
| `useFinger()` | Whether the pointer is a finger (`pointer: coarse`), kept current as it changes: the rule Matter's own parts follow, under which a control's target is 40 px, its glyph keeping its size (`src/renderer/styles/touch.css`). The room, not the pointer, decides a narrow layout |
| `useCompact()` | Whether the page is compact (a phone's, or any as narrow), which one window fills: what has a place of its own on a computer and stands in the dock on a compact page is drawn by it. Any other narrow layout goes by the room, in CSS. `false` outside Matter's window |
| `HandRow({ icon?, name, line?, problem?, value?, needs?, goes?, end?, onClick?, ...button })` | A list's row in the hand, from edge to edge, for a quark that has none of its own to restyle: `icon` (20 px), `name`, `value` at its end, and `line` under the name only for what must be known of it (why it failed, what it needs, where it stands), read whole, so kept short. `goes` ends it with a chevron, for a press that goes to a page; `needs` is a dot that says aloud what it needs of the person; `problem` is a failure below the row, `end` a control of its own beside the press (a switch). With no `onClick` it is only read. An `ActionMenu`'s `button` can be spread on it. Draw it only where `useInHand()` says so: the desk has its own rows |
| `useInHand()` | Whether the page is in the hand: compact, under a finger (a phone). There a window's list and its item are pages of their own ([SidebarLayout](#sidebarlayout)) and the size variables take their larger values. A narrow window on a computer is compact and not in the hand. `false` outside Matter's window |
| `useFullPage(bare, onBack)` | For a view whose picture is the page (a document, a slide playing). In the hand the view runs under the page's head and bar, which lie over it: `--matter-head-room` and `--matter-bar-room` say what to leave free at its two ends. While `bare`, head, bar and Matter's mark are gone, nothing under them moves, and Back or Escape calls `onBack` before anything else: to say `bare` no longer, or to leave what fills the page. Off a phone it does nothing |
| `relativeTime(at, useNow())` | When something happened, as Matter says it ("just now", "12 min", "3 h", "yesterday", then the date). `useNow` is Matter's one clock for times shown: it moves every 30 s while something shows a time and Matter is visible, and stops otherwise, so a quark runs no timer for times |

**A window's acts.** `WindowActions` takes the page's one act and two lists of `ActionMenu`'s entries, and Matter draws them where they belong:

| | On a computer, and outside Matter's window | On a compact page (a phone's) |
| --- | --- | --- |
| `lead`: one act, a `WindowLead` (a `MenuAction` that may say `waiting`) | A button where the element stands, in words alone, filled while it can be pressed. Why it is off, or its `detail`, is its tooltip | The first row of the sheet the title opens; in the hand (`useInHand`), of the sheet the "…" of its page's head opens |
| `actions`: one to three, each with an `icon` | At the title row's end, by their glyphs: after the quark's ?, a little apart, and before the right panel's toggle, the page's panels as one group (`squareMenu` for a thing's details, `panelBottom` for a panel under the page). Each is named by its tooltip, which says why one is off; where the element stands outside Matter's window | After `lead`'s. In the hand the first is also the item page's one glyph, where the page has no end panel and the act isn't `danger` |
| `more`: `MenuGroups` | Nothing: the page draws those acts itself there (`useCompact`) | The next groups. A submenu unfolds under its row, a layer of Back's own |

- One `WindowActions` for a view, its page owning the list: where a window draws several, the last is shown. In the hand each page of a `SidebarLayout` has its own: one drawn in the sidebar is the list's, one in the main area the item's, one in the end panel that page's. `lead` is one act whatever its words and `actions`' are told apart by their place, so their words may change under the focus, and `more`'s rows by `id`, else by label.
- On a compact page the element draws nothing: what an act opens (a dialog, a form) and its calls live in the page, so closing the sheet ends nothing.
- An act closes its menu or sheet before `onSelect` runs. A failure is the page's own notice, as from any button.
- The title's dot on a compact page shows while a `lead`, `WindowActions`' or a `WindowDock`'s, that can be pressed says `waiting` (something waits for the person: changes to commit, a review to hand over), and steps while one is `busy`, so never at a read. An act that is always there says neither.
- `icon` is an `IconName`, never an element, and for `lead` the sheet's sign. Within `more` every action has one or none has.
- Keys show in tooltips and at rows' ends, and not in the sheet under a finger.

**A page's dock.** `WindowDock` holds what the person reaches for most on a compact page: a search, keys, previous and next (`children`), and one act (`lead`, a `WindowLead`, as `WindowActions`'). `label` names it for assistive technology.

```tsx
<WindowDock label="Threads" lead={{ label: "New thread", icon: "add", onSelect: start }}>
  <SearchField label="Search threads" value={query} onValue={setQuery} />
</WindowDock>
```

| | What it draws |
| --- | --- |
| On a computer, and outside Matter's window | Nothing: draw it unconditionally. What has a place there (a search at a sidebar's head) is drawn there by the quark, by `useCompact` |
| On a compact page (a phone's) | A pill at the foot of the side that draws it (the sidebar, the main area or the end panel of a `SidebarLayout`, else the window), last in its order and out of reach with it. It is in flow: give that side one scroller that fills it, whose words then fade out over the dock until its end is in sight |
| In the hand (`useInHand`, a phone) | The bar at the page's foot, beside Matter's mark, which is there on every page: `children` as its field, then `lead` as a round button. With no `children`, `lead` is in its words and takes the room. A page with no dock keeps the bar's room, for the mark |
| `lead` | Its icon alone where it has one, named by its tooltip, else its words; filled while it can be pressed. Off with a reason, a press says it over the dock until a press elsewhere or Back. `quiet: true`, for an act that is only occasional, draws it unfilled in the hand |
| None declared | Nothing, and no band but in the hand. A quark's own footer stays as it is |

- One for a side. A conversation's is its message box: draw none beside one.
- What it holds is the quark's, state and all; keep it outside `children`, which are drawn anew as the page turns compact.
- In it a `SearchField` is the pill itself; a `<span>` of words starts 11 px in, takes the room there is and is cut short; a button, the kit's or your own, in it or one element down, is 40 px and round. Write none of that, and keep it to one line at 320 px.
- What opens from it opens upward. A menu on the page it is under ends over it.

**What a window loads.** It runs what a web page runs: WebAssembly, workers, and `<iframe>`s of files on the disk. Matter's page policy says where the rest comes from (`pagePolicy`, `src/contract/page-files.ts`):

| Kind | From |
| --- | --- |
| Fetches and sockets | `https:` and `wss:`, and `http:` or `ws:` to `localhost` and `127.0.0.1` |
| Images | The package, the disk, `data:` and `blob:` URLs, and the web over `https:` or `http:` |
| Video and audio | The package, the disk, `data:` and `blob:`: the backend fetches one from the web into its data folder |
| Fonts | The package, the disk and `data:` |
| A file on the disk | `client.fileUrl(path)`, never a network share's |
| A website | The person's browser, `client.openExternal(url)` |

**Dialogs and the Controller.**

- A window is glass (`backdrop-filter`), so it holds anything `position: fixed` inside it.
- `ModalBackdrop` holding a `ModalPanel`, and `ConfirmModal`, are a sheet over the quark's window alone: it covers the window's body, and leaves its header and Matter's other windows usable; a menu the header opens (the computer chooser, a phone's sheet) draws over the sheet and takes its own presses. Drawn outside a window, as by the Controller, one covers all of Matter. Escape or a click outside closes one only in that window, unless `dismissible={false}` (`cancelDisabled` on `ConfirmModal`) (`src/ui/Modal.tsx`). On a phone the panel is a sheet that rises from the page's foot and a finger drags away: a last row of nothing but `Button`s stands at its foot, each its width, the last of them on top.
- A Controller is the computer's own window's: mounted there once while the quark is ready, for what the backend asks of a window. It is not mounted in a browser, on a phone, or for another computer's run: never keep in it what a page made.
- What a part made that must reach its computer's quark though the part goes (a save) is sent with `useLastingCall`, from a queue of the quark's own that tells `answered`, `notRun` and `unknown` apart; it waits for that computer and its run, from any device, while the page is open.
- `defineUi({ Controller })` mounts apart from its windows, in Matter's own window of the quark's computer alone (not a browser page of that computer). Matter's page gets no animation frames, and its timers slow to one a second and then one a minute, while Matter's window is hidden, minimised or, on macOS, fully covered by another app, which is when agents work: a Controller's work runs on messages, promises and synchronous drawing, and never waits on `requestAnimationFrame`, a timer or being painted.

**What `defineUi` must match.** Matter checks the UI as it loads it, and a mismatch shows on the Overview as why the UI didn't load (`uiMismatch`, `src/renderer/quark-runtime.tsx`):

- `settingsPages` and `backgrounds` have a component for exactly the pages and backgrounds `quark.json` names.
- `views` has places exactly when `quark.json` has a `window`: the build refuses a `window` with no place in `ui/views.ts`, and places with no `window`.
- `views` is the one `ui/views.ts` exports, and `components` has one for each view and no other (`TypeError` otherwise).

#### SidebarLayout

What `SidebarLayout` does for the quark (`src/ui/sidebar.tsx`, `src/ui/sidebar-geometry.ts`):

| When | What it does |
| --- | --- |
| Drawn | The sides lie on the window's own ground, each set apart from the main area by one quiet line (`--matter-border-subtle`). Draw no ground, tint or line of your own beside them: the chosen row says where the person is. A side lying over the main area as a drawer is raised, with a shadow, but for the sidebar on a compact page, which fills it |
| Always, in Matter's window | The title row has a button for each side, which puts it away and brings it back, each on its own; on a compact page the sidebar's is the pill's first, and the right panel's is in its sheet; in the hand there are none but the end panel's, the glyph in the item page's head. The window remembers that and the chosen widths across closing and restarting |
| A side is put away | It is out of reach of the pointer, the keyboard and assistive technology. Given `rail`, the sidebar shows the rail instead, taking only the rail's measured width. The end panel disappears entirely |
| The person resizes | By dragging a side's edge or with ←/→ (Shift for four times as far). Home or a double-click resets the width |
| Side by side | No column is drawn narrower than it reads: the sidebar at least 140 px, the main area 360, the end panel 320. All three fit from 820 px, the sidebar and the main area from 500 |
| Too narrow for the three, or for the sidebar and the main area where no end panel is beside it | The sidebar starts put away, and its title-row button opens it over the content as a drawer, so nothing scrolls sideways. The end panel stays beside the main area. The person's own choice of open or put away is neither read nor written there, and comes back as the window widens. On a compact page it opens over the whole layout, the end panel too, with no edge to drag: what it covers keeps its width under it, out of reach and unseen |
| In the hand (`useInHand`, a phone) | No drawers: the sidebar is the list page and the main area the item page, each filling the window. A window opened plainly (its tile, the palette) is at its list, one opened at a place (a link, a card, a notification, `useOpen`) at its item, and one brought back is as it was left. `picked()` pushes the item over the list. Back, the head's chevron, a finger from the left edge or the system's own, returns to the list, the place kept, and from the list goes home; with words in a `SearchField`, it empties that first. A view whose `parent` isn't the quark's first view goes there first. The end panel is a page over the item, and Back returns from it. Each page stays mounted, keeps where it is scrolled, and has a head of its own: the list's says the quark's name, the item's the window's (`useWindowName`), so say neither again. Give the layout by `defineUi({ layout })`: drawn inside each view it is made anew at a new view, with no push and the list's place lost |
| Too narrow for the main area and the end panel, below 680 px, and not in the hand | One at a time, the main area first: the end panel is a drawer that starts put away, and its title-row button opens it over all of the main area (out of reach while covered, no edge to drag) and puts it away. The sidebar sits beside the main area where the two fit. As with the sidebar's drawer, the person's choice is neither read nor written there, and a window that widens and narrows again starts with it put away. On a compact page an end panel the person opened or closed stays so as the page turns |
| The end panel's drawer is open | Opened, it takes the focus. Escape in it or a click beside it puts it away, the focus back on its title-row button. A panel open beside the main area that becomes a drawer as the window narrows, with the focus in it, gives the focus to the page |
| The sidebar's drawer is open | A pick, a click beside it, or Escape in its window puts it away. A pick is what the sidebar says it is: its handler calls `useSidebar().picked()`, from a component inside the layout. Anything else pressed there is an action, which leaves the drawer open and the focus on it, so a card it opens gives the focus back to it; a sidebar that never says it picked stays open. After a pick or a click the focus goes on to the page's heading where it takes focus (`tabindex`; never one in a conversation's words), else its first control (none in a conversation's words, and under a finger no field, which would raise the keyboard), else the page itself, and nothing scrolls, so the row of what is already open leaves it as it was. After Escape it goes to the header's toggle |
| Read from inside it | `useSidebar()` says whether the sidebar is drawn whole (`collapsed`: put away, a rail or a shut drawer), whether the end panel is put away (`endPanelCollapsed`), and gives `picked()`, `showEndPanel()` and `showList()`. Outside a layout, the sidebar reads as shown, the end panel as away (there is none), and the actions do nothing |
| The item shown is closed or deleted | `useSidebar().showList()` returns to the list in the hand, as Back does. At the list, and off a phone, it does nothing |
| Show the end panel | `useSidebar().showEndPanel()` uses the title-row button's action. Already shown, or with no end panel, it does nothing. Call it from inside the layout in response to the person's action that leads into the panel; the person puts it away |
| The window narrows | No saved width or choice changes: only what is drawn |
| The window shows the quark on another computer, at the same source | The place that draws the layout stays mounted: the sidebar keeps its scroll, what it folded and what is typed in it, and reads the other computer, while the main area and the end panel are drawn anew for it, each waiting by itself on what it reads first, so the sidebar shows meanwhile. Anything the sidebar or the place keeps by one of its quark's own IDs (a pick, a selection) then names that ID on the other computer: keep none across it. At another source the window draws that computer's own code from its start |
| Outside Matter's window, as in a quark's tests | Both sides stay open, with widths of their own |

### Commands and the palette

From `templates/examples/shortcuts/src/service.ts` and `ui/index.tsx`:

```ts
export const commands = defineCommands({
  focus: { title: "Focus the button", keys: ["Alt+F"] },
  increment: { title: "Add one", keys: ["Alt+I"], run: Counter.increment },
});
// …
useCommand(commands.focus, () => button.current?.focus());
```

`defineCommands`, listed in `defineQuark({ commands })`, gives each command a `title`, default `keys`, and one action:

| Action | What it does |
| --- | --- |
| `run: Service.method` | Runs a no-input method |
| `open: { view, params? }` | Opens the view. Its params are typed by the view, decoded strictly by the build, and reach the view as written |
| Neither | A window command, registered by `useCommand` while mounted. Outside Matter's window, as in a component test, `useCommand` registers nothing |

- A quark declares at most 100 commands, each with a title of at most 80 characters and four default keys (`COMMAND_LIMITS`): the build refuses more.
- A command's name is camelCase, 64 at most. A key holds Mod (⌘ on Mac, Ctrl elsewhere), Ctrl or Alt, or is a function key. No chord comes twice in the set, within one command or across two, on a Mac or elsewhere: `defineCommands` refuses it with a `TypeError` (`src/sdk/quark-commands.ts`).
- The palette lists running quarks' `run` and `open` commands, with or without a window, and the window commands the front window has registered (`src/renderer/shortcuts/use-shortcuts.tsx`). `open` reuses a window at that place, else the last-used one.
- Keys run only for the quark in front, and a window command only in the front window that registered it.
- Fields keep keys unless the command says `inFields: true`. Modals keep every key.
- An element that keeps its own keys, as a terminal keeps its shell's, sets `data-matter-keeps-keys`: off a Mac, while the focus is in it, Ctrl or Mod with a letter alone (Ctrl+K, the palette) stays its (`keepsShellKeys`, `src/renderer/palette/entries.ts`).
- Settings → General → Shortcuts changes or clears (Backspace, Delete) any installed quark's keys, a stopped quark's included. Tab and Shift+Tab leave recording and move the focus as usual.
- A conflict keeps both bindings, and Settings shows which runs: the latest person-set binding, then a person-set one, then Matter's default before a quark's.
- The person's bindings are kept by installation, so another quark's stay apart (`src/renderer/shortcuts/registry.ts`).

**Palette items.** `Palette.publish(entries, { search? })` replaces the quark's searchable index, as `templates/examples/palette/` does. An entry has `id`, `title`, `kind`, `target`, and optional `detail`, `keywords` and `actions`.

- `Palette.open(view, params)` and `Palette.run(method, input)` make targets, and `Palette.search(view, "param")` the search. A method target needs no agent tool, and runs through the same allowed-action and confirmation checks as any call.
- Entry IDs are unique in the index, and action IDs within their entry.
- `Palette.publish` succeeds once main has handled it. Main checks each publish against the running package. Invalid IDs fail `INVALID_INPUT`, leaving the index as it was. A publish equal to the last sends nothing (`src/quark-host/quark-natives.ts`).
- Matter fits the display text, and owns the index's identity and pace.
- Quark-wide actions are commands, not items.

| `PALETTE_LIMITS` (`@matter/sdk`, `src/sdk/palette.ts`) | Value |
| --- | --- |
| `entries`, `bytes` | 500, 256 KB |
| `actionsPerEntry`, `keywords` | 8, 8 |
| `idChars`, `titleChars`, `kindChars`, `detailChars`, `keywordChars` | 128, 120, 40, 160, 40 |

### Styling

From `templates/examples/views/ui/styles.css`:

```css
.reading-title {
  flex: 1;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--matter-radius-small);
  background: none;
  color: var(--matter-text);
  font: inherit;
  justify-content: flex-start;
  cursor: pointer;
}
.reading-title:hover {
  background: var(--matter-raised);
}
```

The person chooses a theme, font, shape and density, and every quark follows.

A quark styles only with the variables of `src/sdk/appearance.ts`: `COLOR_ROLES` (surfaces, text levels, accent, `ok`, `warn`, `danger`, `info`, `--matter-added` and `--matter-removed` under a diff's lines, and `--matter-hue-1` to `-6` for categories), `TYPE_AND_SHAPE_VARIABLES` (`--matter-font`, `--matter-font-display`, `--matter-font-mono` for code and data, the radii, and the sizes below) and `MOTION_VARIABLES`, Matter's motion:

| Variable | For |
| --- | --- |
| `--matter-motion-quick` | A state's colour: hover, pressed, chosen (120 ms) |
| `--matter-motion-arrive`, `--matter-motion-leave` | A small thing arriving or leaving: a popover, a row, a card (160 and 120 ms) |
| `--matter-motion-move` | Something window-sized moving or resizing (220 ms) |
| `--matter-ease-out`, `--matter-ease-in`, `--matter-ease-move` | Arriving, leaving, moving in place; none overshoots |

Sizes have a value at the desk and one in the hand (`useInHand`), so what uses them is right in both with no media query (`src/renderer/styles/tokens.css`):

| Variable | For | Desk | Hand |
| --- | --- | --- | --- |
| `--matter-size-large`, `-title`, `-body`, `-small`, `-caption`, `-code` | Text | 21, 14, 13, 12, 11, 12 px | 24, 17, 16, 14, 13, 12.5 px |
| `--matter-row`, `--matter-row-tall` | A row's least height, with one line and with two | 32, 44 px | 52, 64 px |
| `--matter-gutter` | The room at a page's sides | 12 px | 16 px |
| `--matter-target` | What a press needs | 28 px | 44 px |
| `--matter-bar`, `--matter-bar-room` | The bar at the foot, and what a scroller lying under it leaves free at its end, the system's own bar included | 0, 0 | 52 px, and that with its margins |
| `--matter-head-room` | What a view that runs under its page's head leaves free at its start (`useFullPage`), the system's own bar included; 0 in every other view | 0 | 0, or the head's 48 px and that |

Under reduced motion arrive, leave and move are 0 ms, so a transition or animation on them is still with no media query of the quark's own. A card drawn in another client has none of them, so it is still there too; it has the sizes at their desk values (`rolesFromHost`, `src/sdk/mcp-apps.ts`).

Every text role is readable in every theme Matter ships, as it is drawn: on the window, on `--matter-raised`, and through the thinnest glass Appearance allows over the backdrop. Each reaches 4.5:1 there, as far as the theme's own text does, so `--matter-text-faint` holds for text of any size; in a light theme faint and secondary may meet at that floor. `ok`, `warn`, `danger` and `info` are four colours in every theme: a theme whose slot isn't of that status's hue takes Matter's own colour for it (`themeVariables`, `src/sdk/appearance.ts`; held by `tests/themes.test.ts`). In light themes status colours darken toward black to keep their hue while meeting the same contrast floor. A tint under text, such as the accent's under a chosen row, takes contrast away: there use `--matter-text`. A diff's added and removed lines lie on `--matter-added` and `--matter-removed`, used as they are: the theme's own green and red at one OKLCH lightness (0.70) and chroma (0.15), at 16% over the panel, so a line reads as a colour in light themes too, where status colours are darker, and text on it keeps its 4.5:1. Matter's own diffs use them.

| Rule | When broken |
| --- | --- |
| A colour is a `--matter-*` variable, `currentColor`, `transparent`, `inherit`, or `color-mix()` of those. No font is named, in `font-family` or a `font` shorthand's families | The build, in the quark's CSS files, at the file and line; `@matter/sdk/lint` in a window's colours only, in inline styles and `ui/` strings |
| No `:root`, `html` or `body`: set variables on the view's outermost element | The build |
| What is for the hand alone is `[data-hand] :scope .x`, never `[data-hand] .x`: Matter marks its page, outside the quark's scope, where only a selector that says `:scope` (or `&`, nested) reaches | The build |
| At-rules only `@media`, `@supports`, `@container`, `@layer`, `@scope`, `@starting-style`, `@keyframes`, `@charset`, or a bundled `@import` from the package | The build |
| A `@keyframes` name is the quark's ID or starts with `<id>-` | The build |
| No class of Matter's own (`.matter-…`) in a selector, an `@scope`'s root and limit included: style the quark's own class, which a `@matter/ui` part takes as `className` | The build (`src/sdk/build/style-scope.ts`). The rule reads selectors in the quark's CSS files: inline styles and a `<style>` the window adds as it runs are past it |

- The build reads every CSS file the window's bundle takes in, a dependency's too. Under `node_modules` only the first rule is waived: a library's colours and fonts are its own, and its `:root`, `body`, `@font-face`, `@keyframes` names and `.matter-…` selectors fail the build as the quark's would. What a library draws outside the parts Matter marks, such as a portal to `document.body`, the quark's CSS doesn't reach.
- A `<style>` a window adds as it runs is past every check: an installed quark's window shares Matter's page (`AGENTS.md`), so keep styles in the quark's CSS files.
- The build wraps the quark's CSS in `@scope` to its mark (`scopeStyles`, `src/sdk/build/style-scope.ts`). Matter marks the root of every part the quark draws, dialogs included (`src/sdk/quark-scope.ts`), so `button { … }` reaches every button inside those parts, `@matter/ui`'s included, and none outside them. The scope has no lower edge: a gluon another quark draws inside the quark's view is reached too. Style the quark's own classes, as the examples do, rather than bare elements.
- With glass on, `--matter-window` and `--matter-sunken` are glass. What floats over a view fills with `--matter-raised`, which stays solid, and so do Matter's own parts in a view: `@matter/ui`'s fields, menus, dialogs and conversation, and another quark's gluon box (`src/renderer/styles/glass.css`). A quark painting its own ground (a terminal, a canvas) reads `useMatterVariables()["--matter-glass-density"]` (a percentage; `"100%"` means no glass), which updates when Glass changes.
- Density zooms the window. A chart reads literal colours with `useMatterVariables()`, and the mode, `dark` or `light`, from its `"color-scheme"`.
- `StatusDot` draws ✓ for success, ! for attention and a filled danger-colour dot for failure. Give it a `title` to name the state for assistive technology; without one it is decoration. Work under way is `Working`, never a `StatusDot`.

### Themes and backgrounds

**A theme** is `themes/<name>/colors.toml` in a quark: a lowercase name of 64 at most, and 50 themes at most.

From `templates/examples/theme/themes/dusk/colors.toml`:

```toml
# A theme: its folder's name is its name, and it joins Appearance as <quark id>/<name>.
mode = "dark"

# The windows, what is set into them (fields, code), and the desktop behind them.
background = "#1b2033"
dark_background = "#151a2b"
darker_background = "#0e1220"
# Only lightens the tile of Matter's mark in a light theme.
lighter_background = "#2a3150"

# Text, and a brighter text for titles. Matter uses the text colour as given.
foreground = "#c9d1ea"
bright_foreground = "#e6ebfa"

# Primary buttons and what is chosen.
accent = "#8aa4ff"

# Success, warning, error and information. Cyan and magenta also tell categories
# apart. Matter adjusts each one so it reads on the background.
green = "#9ad19a"
yellow = "#e8c97a"
red = "#ef8f9a"
blue = "#8aa4ff"
cyan = "#86d0d6"
magenta = "#d39ae8"
```

`mode` is `dark` or `light`, and each of the 13 colours is `#rrggbb` (`PALETTE_KEYS`, `src/sdk/appearance.ts`). A line that isn't `key = "value"` or a comment fails the build, and other keys are ignored (`parsePalette`).

The build checks each. Appearance lists each by its name and the quark's title, following installs and removals (`src/server/themes.ts`). Its **Quarks with themes and backgrounds** section lists every installed quark declaring either, including those switched off or failed. A window whose theme went away falls back as for a deleted theme. Matter builds in `tokyo-night` alone. Its others come in Matter's themes (`quarks/appearance`), whose `matter-theme` skill says how to choose colours.

**A background** is the stage behind the windows, drawn by a quark's UI in that quark's scope, so its CSS applies. `quark.json`'s `backgrounds` names them, and `defineUi({ backgrounds: { sky: Sky } })` draws each ([what `defineUi` must match](#ui-composition)). It needs no window or backend. The person's choice is `appearance.backdrop`, `{ quark, name }` or `null`. A phone draws it with the copy of a computer it reaches, at its own size.

| `BackgroundProps`, from `@matter/sdk/window` (`src/sdk/backgrounds.ts`) | What it is |
| --- | --- |
| `palette`, `viewport` | The theme's colours; the stage in CSS pixels |
| `titleRow` | The top row clear of the window's buttons |
| `compact` | Matter's page is compact, as the frame decides it (`isCompact`, `src/renderer/window-layout.ts`): one window fills it, when two panes don't fit across it, or under a finger when it is under 600 px tall (a phone on its side). The title row then holds the window's pill and the mark, which a background's caption there would meet, and the background shows through the window and home at the person's glass |
| `still` | Reduced motion: paint one frame |
| `clock` | Matter's animation clock, `{ ms, now(), subscribe(listener) }`: 8 steps a second, none while hidden or, where Matter's page is compact, while home or a window covers the stage with solid glass. A background moves only on it, and paints what never changes once per palette and size |

The stage stays plain while the UI loads, on a phone until a computer that has it connects, and when its quark is off or fails, which Appearance says. `@matter/ui`'s `pixelArt` is Matter's pixel style as a toolkit: theme colours over the darkest ground (`tinter`), ordered dithering (`threshold`, `ramp`), ink lists, noise, seeded randomness and painting a canvas (`src/ui/pixel-art.ts`). The `matter-background` skill says how to use it.

### The quark's page

Each quark has one page in Settings, made of the parts Matter's own pages are: tabs, and under each cards of rows. The shell draws everything but the quark's own settings pages.

| Tab | What it holds | Shown when |
| --- | --- | --- |
| Overview | `description` in one line; a card with its `version`, where it came from, its notifications, its data and Remove; then `guides`, a row each that opens in place. It says why a UI didn't load | Always |
| Settings | Matter's rows, then its own settings pages, the first going on from the rows and each after it under its title | It declares settings rows or pages; its pages draw while it runs |
| Allowed actions | Each permission with its switch | It declares `permissions` |
| Tools | Each agent tool by its `title`; one that writes says it can make changes. Tools under a permission share its heading, with On or Off opening its switch | It has agent tools |
| Log | Its log, or one quiet line while it has none | It has a backend |

A quark with no window has no window or menu entry. A quark that is off says so, with Turn on. `description` and `guides` are its documentation.

## Agents

### Agent tools

From `templates/examples/tools/src/service.ts`:

```ts
send: {
  input: Message.fields,
  output: Sent,
  errors: [AlreadySent],
  // Matter refuses it while off, before and around the confirmation.
  permission: "send",
  tool: {
    title: "Send a message",
    description: "Sends `text` to `to` once the person approves it; answers `{to, text, at}`.",
    outside: true,
    // Every send waits for the person's yes (Person.confirm): the mode asks nothing more.
    asks: true,
    card: views.sent,
  },
},
```

A method with `tool` (`ToolSpec`, `src/sdk/service.ts`) is an agent tool too, served by the same handler with the same checks.

| `tool` | What it says |
| --- | --- |
| `title` | A plain name people read by each call ("Query Postgres"), 60 at most. Matter's conversations name a quark's call by its tool's title and the quark's icon while the tool is installed, and by the tool's name once it isn't (`src/ui/conversation/tool-steps.ts`) |
| `description` | What it is for and when to use it, in two sentences and 240 bytes at most (`TOOL_DESCRIPTION_BYTES`, refused by the check and the build). What an input means is in its field's description, which the published schema keeps; the rest is in a failure's guidance or the quark's skill |
| `read`, `outside`, `destructive` | It only reads (else a write); reaches outside Matter; deletes or overwrites what can't be had back. A `read` tool is neither `asks` nor `destructive`: its type refuses either, and so does the build. A `read` tool runs without asking the person in every mode, read-only too, on Claude, OpenCode and Pi, which tell Matter which tool they want to run, and on Codex, which doesn't ask for it. Any other tool is asked about as the mode says. A `read` call its quark stops under (a restart, an update, a removal, a crash) or that passes its deadline gets `mayHaveRun: false` and words that give the declaration as the reason: "Code was restarting before answering. That tool only reads, so call it again once it is ready." Nothing checks `read`: mark it only on what changes nothing. Any other call cut so may have taken effect |
| `asks` | Every call an agent makes waits for the person's own yes before it changes anything (`Person.confirm`, or the quark's own ask in its window), so the agent's mode asks nothing more: the person meets the quark's ask alone, outside plan mode and where the engine identifies the tool. With its allowed action undecided, Matter's own card turns the action on first, saying the quark asks before it acts; the handler starts only after that yes, and its own card follows. Matter takes the quark’s word for it, as for `read`: the handler must wait for its own yes before acting. Mark only a tool that asks on every such call; with `read`, the build fails |
| `card` | The view drawing its answer ([Cards](#cards)) |
| `describes` | Each call can be said in one line before it runs, from its input and the asking own agent's key, which Matter shows where the person approves it ([below](#saying-a-call-in-one-line)) |
| `ownAgents` | `true`: only agents this quark opened (and their helpers) see this tool in `tools/list`, `matter_quark_operations`, its describer, and any card resource used only by hidden tools, and may call it through `tools/call` and `matter_quark_call`. Filtered by the original caller's installation; every other caller gets `UNKNOWN_OPERATION` (or an unknown card resource), as for a tool that doesn't exist |
| `picturesFor` | `"agent"`: the pictures its calls attach are for the agent, which checks its own work by them (a `look` tool's). The model gets them unchanged; Matter's conversations draw none of them under the call, finding the tool by the name the engine reports (`picturesForAgent`, `src/ui/conversation/tool-steps.ts`). A conversation on another computer reads its tools from that computer's quarks. A call through `matter_quark_call` that names another computer (`on`) is looked up among the quarks of the conversation's own computer, so its pictures draw unless the same tool there says so too |

The tool needs its method's `permission`: `tool` has none of its own.

- **Name:** `matter_<id>_<snake_case(member)>`: each capital becomes `_` and its lowercase letter, and digits stay, so `waitFor` is `matter_browser_wait_for` (`toolName`, `src/sdk/tool-names.ts`). 48 at most (`TOOL_NAME_MAX`). The name leaves out the service, so two services' tool members must not make the same name: the build refuses it (`src/sdk/build/manifest.ts`). An agent names it apart from its quark by what follows the prefix (`wait_for`): `matter_quark_operations` lists that, or answers one by `{ quark, operation }`, and `matter_quark_call` takes it, never the member.
- **Transport identity:** a request carrying `x-matter-tool-identity: 1` gets `x-matter-tool` in each listed parameter schema with the exact name above, including `matter_quark_operations`. Pi's gate asks for it; other listings keep their ordinary representation. It is a schema annotation, adds no argument and grants no access. Pi's gate reads it after Pi renames the tool; a quark supplies nothing extra.
- **One thing:** a tool does one thing. What differs by a mode is two tools.
- **Answer:** JSON, a string as itself, or "Done." for `undefined` or `null`, at most 64 KB (`QUARK_LIMITS.agentResultBytes`). One that can outgrow it gives a page and says how to ask for the next; one thing is answered whole. Past it, the call fails `RESULT_TOO_LARGE`, telling the agent to ask for less where the tool takes a narrower input, else to tell the person. `Call.attach` adds parts after it, for agents alone ([below](#attached-parts)). A window or another quark calling the method gets only its `output`.
- **Task:** a call that asks the person answers with a task and goes on (`src/quark-host/tasks.ts`). So does one past 30 s (`callMs`) whose method declares a longer `timeout`. One with the default deadline ends at 30 s with `QUARK_TIMEOUT`: declare a `timeout` for slow work. `matter_task` reads a task and `matter_task_cancel` interrupts it, so a cancelled write has an unknown outcome. A task's answer meets the answer's bound as it ends, as a direct one does (`boundedResult`, `src/quark-host/answer-size.ts`).
- **Listing:** the endpoint lists every quark that runs, is starting, or is stopping to start again, from its manifest. One turned off, failed or unavailable isn't listed. A call before it is ready answers `QUARKS_STARTING`. When what is listed moves mid-session (a quark installed, removed, turned off or on, failed, or updated with other tools), every open session hears MCP's `tools/list_changed`, and Matter's own engines list the tools again, at the latest from their next turn. An agent whose client hasn't listed them reaches them through `matter_quark_call`, as either install tool's answer says (`reach`).

#### Saying a call in one line

From `tests/fixtures/call-lines/src/`:

```ts
import { callLine } from "@matter/sdk/backend";

move: {
  input: { card: id, to: Schema.String },
  errors: [NoSuchCard],
  tool: { title: "Move a card", description: "Moves card `card` to column `to`.", describes: true },
},
// …
implement(Board, handlers, {
  describe: {
    move: ({ card, to }) =>
      Effect.map(found(card), ({ title, column }) =>
        column === to ? undefined : callLine`Move ${title} from ${column} to ${to}`,
      ),
  },
}),
```

Write lines with `callLine`, a pure tagged template from `@matter/sdk/backend`: `` callLine`Move ${project.name} to ${section}` ``. Every interpolated string is a name, with runs of whitespace or controls made one space and its ends trimmed; a finite number stays as written. Any other value throws a `TypeError` naming its one-based interpolation position: a describer bug, logged by its quark, which leaves the approval with the tool's title. Names shorten longest first, ending in “…” between whole characters, so literal words and later clauses keep their room within `QUARK_LIMITS.describedMax`. A shortened name keeps its first whole grapheme and at least eight code points including the ellipsis where whole graphemes allow, or its full length when shorter. A space before the ellipsis may be dropped. When preserving those whole-grapheme floors exceeds the budget, the line runs over and Matter's own cut applies. Literal words are never cut by `callLine`. A part that varies is put together first, as a plain string, and interpolated: the quark's own words (`on ? "Watch" : "Stop watching"`, `` `${count} files` ``), or its words and then a name (`` `, page ${page}` ``, `` `Pinned before ${before.title}` ``). `callLine` treats it as a name: its ends are trimmed, so the template carries the spaces and a part that needs a space before it and may be absent is a choice between two templates; it is shortened from its end only when it is among the longest, so words that follow a name stay in the template. Nothing is added to a line after `callLine` made it.

When an agent's mode asks the person before a call, the approval says what is asked. Without a line it reads "Use Board" over the tool's title, "Move a card"; with one, "Move Launch plan from Doing to Done", with "Board · Move a card" quiet beside it. Details still holds the call's input as it is sent. The call's row in the conversation takes the line too, while its approval waits and once the call ran.

| The describer (`Describers`, `src/sdk/backend/quark.ts`) | Rule |
| --- | --- |
| Where | `implement`'s third argument, `{ describe }`: one for each tool with `describes: true`, and none other. The types refuse a missing one, one for another member, one that needs `Call` (no call has begun) and an answer other than text |
| What it reads | The call's decoded input, a second argument `{ ownAgent: AgentKey \| undefined }`, and what the quark holds. `ownAgent` is exactly what the following call would read as `Call.ownAgent`: the asking agent's key when it belongs to this installation, `undefined` for Matter's agent, an outside agent or another installation's agent. Matter stamps it from the session's endpoint token, never the input; a helper's ask has its call's stamp. Nothing else of the caller crosses. A describer taking only the input still works. It changes nothing, and is asked for calls the person may decline |
| When Matter asks | Only when an agent's engine asks the person about a call of this quark's tool through Matter's endpoint, after the approval shows, of the running quark alone, and only when the call would be let through once its allowed action is on: the gate the call meets before the quark sees it (Matter running, the quark's run and revision, a declared method, input that fits; `Router.describe`). A call refused otherwise, its allowed action not on included, gets the approval without a line (`describeCall`, `src/quark-host/described-calls.ts`): no describer runs for a call before the person allowed its action. Matter's own card for an undecided action says the call in its own words, the tool's title and its input |
| Its time | 2 s (`HOST_LIMITS.describeMs`) for the whole ask, including the session token and caller-record lookup, never waiting on an upstream. Later, the approval stays as it was. A timeout after the quark was asked is noted in its log; a slow caller lookup gives no line without blaming the quark. A line that comes back once the run it was asked of began to stop, or another revision took its place, is dropped |
| Its answer | One line (`describedLine`, `src/sdk/described-call.ts`): its first line that says something; every `Bidi_Control` and `Default_Ignorable_Code_Point` taken out, but a ZWJ or ZWNJ between two characters that draw (an emoji sequence, a Persian word), a variation selector right after its base, and a flag's tags after its black flag; other control characters and runs of space made one space; cut between whole characters to 120 code points (`QUARK_LIMITS.describedMax`), the last "…". `undefined`, a failure, nothing left after cleaning, or none in time: the approval reads as without one |
| Where it goes | The approval, in Matter's page (the panel over the box, the waiting card and line), and the call's row there while the approval waits. Once the person allows and the call runs, the call's own record keeps it, so the journal a quark reads of its agents, a conversation's snapshot and what an agent reads of a conversation carry it for that call. Never the answer's record, never a call declined, withdrawn or refused before it ran, never what a quark hears of its agents' waiting asks |

The approval never waits on the line: it arrives and takes the title's place while the approval is open, its buttons where they were. A quark's own cards are worded by the quark (`Person.confirm`), so a tool with `asks: true`, which the mode never asks about, has no use for one.

When an omitted item means the asking agent's own, resolve it from that second argument, as the handler does from `Call.ownAgent`: `rename: ({ card, title }, { ownAgent }) => …`. Both testing runners can ask for that line with `quark.ownAgent(key).describe(Board.rename, { title: "Ship it" })`, without running the call; `runQuark` needs the key opened first.

The line is the quark's claim about the call, not Matter's: an installed quark is trusted code ([Installation and trust](#installation-and-trust)), and Details is the truth of what is sent.

#### Attached parts

`Call.attach(...parts)` adds `{ text }`, `{ image: Uint8Array, mimeType }` or `{ gluon: { kind, id } }` parts after the answer, in the order given. Its pictures show under the call, unless its tool says they are for the agent (`picturesFor: "agent"`). An attached gluon shows once per reply, under the last call that brought it. A quark attaches none of the place its own agent is in (`Call.ownAgent`'s item, as Code's thread is): Matter can't tell a conversation's own item from another. A task that ends keeps its attached gluons in its report. Main checks them for every caller (`checkedParts`, `src/quark-host/call-parts.ts`), except that only an agent's answer is checked for a gluon whose item is gone:

| Rule | When broken |
| --- | --- |
| An image is PNG, JPEG, GIF or WebP, and `mimeType` is its type | `INVALID_INPUT` |
| At most 8 images (`QUARK_LIMITS.images`), each 20 MB at most (`IMAGE_MAX_BYTES`, `src/sdk/images.ts`) | `RESULT_TOO_LARGE`; for a write, saying it ran |
| A gluon is one of the quark's own kinds, and each goes once. In an agent's answer, its item is there too | `INVALID_INPUT` |
| At most 10 gluons (`GLUON_LIMITS.carried`) | `RESULT_TOO_LARGE` |
| All the parts together are at most 4 MB (`QUARK_LIMITS.resultBytes`) | `RESULT_TOO_LARGE` |

### Cards

From `templates/examples/tools/ui/views.ts` and `ui/index.tsx`:

```tsx
export const views = defineViews({
  sent: {
    title: "Sent message",
    card: {
      input: Message,
      result: Sent,
    },
  },
});
// …
function Sent({ result }: CardPropsOf<typeof views, "sent">) {
  return (
    <p>
      Sent to <strong>{result.to}</strong>: {result.text}
    </p>
  );
}

export default defineUi({
  views,
  components: { sent: Sent },
});
```

A card draws a tool call's answer in a conversation. Its view's `card: { input, result, running? }` are the method's input and output schemas, and `tool.card` takes its ref.

A tool whose card isn't a card view of its own quark fails the build, and so does one whose `output` isn't an object (`Schema.Struct`): a card draws the call's structured result (`src/sdk/build/declaration-reader.ts`). A card needs a UI, not a window.

| The call | Its card |
| --- | --- |
| Answers | Under the call, with the result |
| Goes on as a task | Under the task's line once it finishes, folded to the view's title, unless the conversation already drew it |
| Fails, is declined or cancelled | None |
| Has `running: true` | Under the call from its start, and kept there when it goes on as a task. `result` is undefined until the answer (`CardPropsOf` types it `Result \| undefined`), and the same card draws again with it. If none comes (it fails, is declined, cancelled or stopped), the failure's own message takes its place. Gone when the conversation reopens while it still runs |

Claude and Codex name their call on the request, so a card sits under it from the call's start; a Codex that names none gets it once it answers. OpenCode and Pi name no call Matter can join, so the card is a row of its own in the turn, named as a task's line is ("Terminal · Propose a command"), at the same moments. Either way a running card can be where the person answers what the call waits for.

| `CardProps` (`src/sdk/cards.ts`) | What it is |
| --- | --- |
| `input`, `result` | Parsed by the card's schemas; a record that no longer fits says so |
| `caller` | The agent that called; `{ kind: "outside" }` outside Matter |
| `call?` | `{ id }`, the handler's `(yield* Call).toolCall`, the same while it runs and once it answered, so the quark can match the card to its own record of the call. None in another client |
| `callTool(name, input, signal?)` | One of the quark's own tools by its own name (`"send"`), through every check an agent's call meets; `signal` stops it |

- The agent reads the tool's own result, unchanged: the card is beside it.
- The call's record keeps the card: the quark, view, revision, caller, call ID, and input and result together up to 32,768 characters of JSON (`QUARK_LIMITS.cardDataBytes`, counted by `JSON.stringify(…).length`, `src/sdk/cards.ts`). Past it the record keeps no data, and the card says "This step was too large to show." A card's structured result counts toward the agent's 64 KB; the card's own copy doesn't.
- Matter draws it in its own page, in the quark's scope, with its window's services and live state. It grows to 420 px, then scrolls (`src/renderer/styles/quark-slot.css`); the way to the quark's window is an icon at the end of its call's step row. A card that draws nothing shows nothing.
- In place of a stale card, Matter says why it can't draw one: the quark was removed, no longer has that card view, is off, or isn't running yet (`src/renderer/ViewSlot.tsx`).
- The build also makes each card an MCP App, `matter/cards/<view>.html` (`src/sdk/mcp-apps.ts`), which the endpoint serves at `ui://matter/<id>/<view>`. Other clients draw it with `input`, `result` and `callTool` only.
- There its styles stay scoped as in Matter, and Matter's theme roles come from the host's style variables (`rolesFromHost`). What a window loads only when it draws it (diagrams, formulas, code colours) shows as text there (`src/sdk/build/card-apps.ts`).

### Skills

From `templates/examples/gluons/skills/notes/SKILL.md`:

```markdown
---
name: notes
description: Use when the person asks about their notes, or a message or list holds a Notes gluon (kind pinned-note) whose note you need to read.
---
```

A skill in the Agent Skills format says when to use the quark and how. The build lists each in `skills`, and makes the package the plugin `matter-<id>`.

| Rule | When broken |
| --- | --- |
| A name is lowercase words joined by `-`, 64 at most; a description 1,024 | The build |
| No `plugin.json` in `skills/`: Codex names a skill by the nearest one | `QUARK_SKILL_REFUSED` |
| `matter-<id>:<name>` is at most 129 characters, or Codex leaves it out | `QUARK_SKILL_REFUSED` |
| Each folder in `skills/` holds a `SKILL.md` whose front matter `name` is the folder's name, with a one-line `description` | The build (`src/sdk/build/quark-build.ts`) |

- Matter's and quarks' agents have the running quarks' skills from their session's start: on Claude, Codex and Antigravity as `matter-<quark>:<name>`, on OpenCode and Pi by each skill's own name.
- An outside agent reads them on demand: `matter_skill` lists them all, each with when to use it, and reads one. Matter's instructions say to read a quark's skill before using it.
- On Claude, Codex, Pi and Antigravity a session keeps the skills it started with, so an update or removal reaches them when a new session starts; OpenCode reads its skills folders again as they change, within the session. Matter reads only skills the manifest names.

### Confirmations, quark agents and notifications

#### Allowed actions and confirmations

From `templates/examples/tools/src/index.ts`:

```ts
yield* Person.confirm({
  title: `Send to ${message.to}?`,
  rows: [{ label: "Message", value: message.text }],
  confirmLabel: "Send",
});
// What the person approved is what goes: nothing is looked up again.
yield* deliver(message);
```

A permission is what `quark.json` declares (`permissions: [{ id, title }]`) and the person reads as an allowed action in Settings → Allowed actions. Name each permission's `title` as a verb phrase saying what the quark may do, with no "Let agents" (`"Send messages"`).

Choosing how to guard a tool:

- `read: true` when it changes nothing and shows nothing private.
- A `permission` when it shows an agent the person's private things, acts for them outside the quark, or changes what is theirs: a read tool may name one too.
- `Person.confirm` with `asks: true` when the person should see each act.
- A `permission` and `asks: true` together when a standing yes is not enough; `read: true` never goes with `asks: true` (the build refuses it).

```mermaid
sequenceDiagram
  participant A as An agent
  participant M as Matter (main)
  participant Q as The quark's handler
  participant P as The person
  A->>M: calls the tool
  M->>M: allowed action on?
  Note over M,P: Undecided, for an agent's own call: Matter's card first. Its yes turns it on; the handler sees nothing before.
  M->>Q: the call
  Q->>M: Person.confirm(card)
  M-->>A: a task, while the card waits
  M->>P: the card, in Matter's window
  P->>M: Send
  M->>M: rechecks the call chain's allowed actions
  M-->>Q: confirm succeeds
  Q->>Q: acts on exactly what the card showed
```

A quark or an agent can ask. Only the person answers, in Matter's own window. A tool whose every agent call asks this way declares `asks: true`, with the mode and engine limits under [Agent tools](#agent-tools).

| Rule | When broken |
| --- | --- |
| Allowed actions start off; only the person turns them on | Can't be expressed |
| A handler never runs while its action is off, `asks: true` or not: Matter refuses the call before the quark sees it | `PERMISSION_OFF` |
| An agent's direct call of a tool whose action the person hasn't decided meets Matter's own card first: `Turn on "<action>" for <Quark>?`, the call (the tool's title and its input as Matter shows it, every value its schema may mark `writeOnly` masked, behind a reference or in any branch of a union), and every tool the action covers in the installed package. Its yes turns the action on, as Settings → Allowed actions does, and runs that exact call; Keep off keeps it off until the person turns it on in Settings, which no card asks again | A window's call, a call made within another, an action its setup holds and one kept off: `PERMISSION_OFF`; a second call while the card waits: `PERMISSION_ASKED`; the quark changed before the yes: `QUARK_CHANGED`; the switch changed in Settings meanwhile: `PERMISSION_CHANGED` |
| Matter checks again before each card and at the yes, for the call and every call it was made within | `PERMISSION_OFF` |
| The handler acts on what the card showed, never looking it up again | The quark's coded failure |
| Work outside a call checks `Quark.allowed(permission)` just before acting | Matter can't check it |
| A handler already running, which asks nothing, goes on when the person turns its action off: Matter checks at the call's start and at each card | Check `Quark.allowed` before a late step |
| A tool needs its method's `permission`, which `tool` can't change | — |
| Dropping a declaration drops its grant | — |

Matter checks whether the person granted the action (`notAllowed`, `src/quark-host/router.ts`), so an action may also guard work on the quark's own data, such as removing an item. It gates the quark's own window too. An agent reaches only a method with `tool` (`toolNamed`, `src/quark-host/agent-tools.ts`), so a second method with neither `permission` nor `tool` offers the window the same work ungated.

| Asking | Answers |
| --- | --- |
| `Person.confirm(ask)` | Succeeds on yes |
| `Person.ask({ …ask, input: { label, pattern?, secret?, source?: { label, url } } })` | A `Redacted` value the person types |
| `Person.pick({ …ask, alternative: { label } })` | `"confirm"` or `"alternative"` |
| `Quark.confirm({ …ask, permission? })` | Succeeds on yes, outside a call, as the quark |
| `Quark.ask({ …ask, input: { label, secret? }, permission? })` | A `Redacted` value the person types, outside a call |
| `Quark.pick({ …ask, alternative: { label }, permission? })` | `"confirm"` or `"alternative"`, outside a call |

Inside a call, use `Person.confirm`, `ask` or `pick`, so Matter names the caller and enforces its allowed action; outside a call (background work, or a page's prompt with no caller), use `Quark.confirm`, `ask` or `pick` (with `permission` when gated); `Person.notify` tells without waiting for an answer. A `Quark` card is one per quark at a time, and Matter checks its `permission` before the card and at the yes.

A quark may remember a choice for the profile, site and capability the card names. Give the person a way to revoke it, honor the current Matter allowed action whenever it applies, and show a fresh card on every acting call declared `asks: true`.

A typed input's `source` links to where the person gets the value. Its URL must be `https:` with no user name or password. Matter shows the label, the URL's host and an outside-link sign under the input. Opening it leaves the card waiting; Enter in the input still confirms.

A card (`Confirmation`, `src/sdk/backend/services.ts`) has `title`, `confirmLabel`, and optionally `summary`, `rows` (`{ label, value, warn? }`), `declineLabel`, `danger`, `deliberate`, `typeToConfirm`, `details` (`{ label?, items: [{ title?, body, code? }] }`: a heading or a title left out draws no line, and an empty one is refused) and `diffs` (exact `before` and `after` per file).

A confirmation raised by the person's window call holds Matter's window until answered, with Cancel focused and Escape cancelling. A call from an agent leaves the window usable. Rows share left-aligned label and value columns; values wrap in the text face, up to three lines, with their whole text on hover. Commands belong in `details` items with `code: true`.

| A card's limits (`src/sdk/confirmations-schema.ts`) | Value |
| --- | --- |
| `title` | 1–300 code points |
| `confirmLabel`, `declineLabel`, `alternative.label` | 1–100 |
| `summary`, each row's `label` and `value`, `typeToConfirm`, `details` text | 8,000 each |
| `rows`, `details.items` | 50 each |
| `diffs` | 10, with `before` and `after` of 65,536 each |
| `input.pattern`; the value typed back | 200; 65,536 |

A card past these is never shown. In a call it ends unanswered, `ACTION_UNCONFIRMED`. Outside a call it fails `INVALID_INPUT`.

It fails `DECLINED` with the person's note, `ACTION_UNCONFIRMED` when it closed unanswered, `CONFIRMATION_BUSY`, or `PERMISSION_OFF`. Read the outcome with `Effect.exit` or `Effect.catchTag("DECLINED", …)`.

#### Telling the person and agents

The first notification asks Allow, Decline or Later on Matter's notification card, with the quark's name and notification text. The card is taken back once the person has the quark's window in front, and the next notification asks again; none asks while they look there. A told message shows its first line; more lines or a line that does not fit open to the whole text as Markdown. A fitting one-line message stays text.

| Call | What it does | Fails |
| --- | --- | --- |
| `Person.notify({ title, body?, key?, place? })` | A notification: a trimmed `title` of 1–120 code points, a `body` of 500, a `key` of 1–128: `NOTIFICATION_LIMITS` from `@matter/sdk` holds them (`titleChars`, `bodyChars`, `keyChars`), for a quark that builds the text from a person's names to fit it inside them. It succeeds once Matter has it, not once the person read it. A later one with its `key` replaces it while the person hasn't seen it. `place`, made by `Palette.open`, is where Open goes, checked against the running package | `INVALID_INPUT`; `NOTIFICATIONS_OFF`; `NOTIFICATIONS_LIMIT` past 5 a minute (`QUARK_NOTIFICATIONS_PER_MINUTE`) |
| `Agents.tell("matter", text)` | Tells Matter's agent a trimmed text of 1–1,000 code points | `AGENT_NOTES_LIMIT` past 10 a minute from the quark (`MATTER_AGENT_NOTES_PER_MINUTE`); `AGENT_NO_ENGINE` when no agent is chosen in Matter yet (nothing is kept for later); `AGENT_UNAVAILABLE` when Matter's agent isn't there |
| `Agents.tell(agent, text)` | Tells the agent behind a call, `Call.agent`, handed over whole, the same, at the same rate for each agent | `AGENT_NOTES_LIMIT`; `AGENT_UNAVAILABLE` for an agent outside Matter; `AGENT_GONE` once it is gone |
| `client.handToDraft({ to?, items, images? })` | Puts what a window collected into an agent's draft, beside the person's words; `to` is a `Call.agent.id`, Matter's agent without one. It hands something: up to 50 passages (a trimmed `title` of 1–200, `text` of 1–40,960 bytes) and 50 images (a `name` of 1–120, 32 MB each) (`src/sdk/draft-handoff-schema.ts`) | `INVALID_INPUT`; `DRAFT_FULL`; `AGENT_GONE` |

`(yield* Agents).changes` streams how a calling agent may work, or that it is gone.

#### The quark's own agents

From `templates/examples/agents/src/index.ts`:

```ts
// Open lazily: Matter's engines need not be ready during startup.
const open = Agents.open({
  ...DESK,
  folder,
  instructions:
    "Do the tasks handed to you, then say what you did and where it is.",
});
return [
  implement(Desk, {
    open: () => Effect.asVoid(open),
    hand: Effect.fn(function* ({ task }) {
      const desk = yield* open;
      yield* desk.tell(task);
    }),
  }),
];
```

`Agents.open({ key, name, folder, instructions?, engine?, choices?, place?, opens?, access?: "read" })` acquires the quark's conversation under that key.

- The folder must exist. Reopening keeps the folder (another fails `AGENT_DESCRIPTOR_CHANGED`) and takes the new name and instructions. Opening starts no engine and reads no journal: work starts the first, and the first use of `changes` or `read` reads the second.
- `access: "read"` starts a new agent in its engine's read-only mode (each engine's plan mode), saved as if the person chose it: the person may change it. For as long as the agent is recorded, whatever its mode, Matter also starts its engine without the engine configuration its folder and the folder's parents supply: their hooks, MCP servers, plugins, extensions, commands and settings that name a program. So none of a checkout's engine configuration runs because the agent started there. Its version control is the exception: the engines run the folder's version-control program, at the start too (OpenCode runs `hg` in a Mercurial checkout), and Git and Mercurial read the repository's own configuration (`.git/config`, `.hg/hgrc`), which can name programs. So open such an agent only where the repository's metadata is the quark's own, as Code's clones are. It covers the start alone: a command the agent runs with its tools may still be a file of the folder's, as its mode allows, and after the person's Implement or a wider mode it may run the folder's code. The person's own setup outside the folder loads as for any agent, and an instruction file may load as words. Its forks, helpers and side questions keep the same rule, and a helper it asks for on another computer is refused. On an engine with no way to start so (Antigravity), no session starts in the folder: the agent's state reads the failure's words as its `problem` ("Antigravity can't start in this folder without loading the folder's own setup, which this agent never does. Choose another engine."), in `AgentStatus.problem` and the journal's state alike, with no code of its own.
- Without `engine`, a new agent starts on the engine of Matter's own agent (`AGENT_NO_ENGINE` while none is chosen); a recorded one keeps its own. `Agents.list` reads saved agents, `Agents.engines` the engines the person can start one on now, and `Agents.options(engine)` an engine's options: each option's `values` are what can run, `value` is `"default"` while none is chosen, and `default`, where the engine says, is the value it runs then.
- `Agents.statuses` streams one entry per agent this run opened, keyed by agent key. `AgentStatus` has `engine`, `connection`, `running`, `settled`, `waiting`, `questions`, `approvals`, optional `model`, optional `problem` and optional `standing`: how it stands, as a row says it in a word (`AGENT_STANDING_WORDS`): `failed`, `approval`, `input`, `setup`, `working`, `connecting`, `waiting` (on work it started), `plan`, none at rest. `agentStandingOf(state)` gives the same from a journal's `AgentState`, and `AGENT_STANDS_ON_PERSON` holds the three that wait on the person. `model` is `{ value, name }` from the engine: the pending choice, otherwise the running model, absent if unnamed. No journal is read. An absent agent is at rest; ending the quark process closes its agents.
- Failures keep main's codes (`AGENT_NOT_FOUND`, `AGENT_DESCRIPTOR_CHANGED`). Every request to an agent has 30 s (`QUARK_LIMITS.callMs`, `src/quark-host/agents-service.ts`), apart from the method's own deadline, then fails `AGENT_REQUEST_TIMEOUT` with an unknown outcome.
- `Call.ownAgent` recognises the quark's agents: `Call.agent` carries no key. A grant beyond quarks also checks `caller.kind === "agent"`: a relay reads `"quark"`.

| Handle | What it does |
| --- | --- |
| `tell(text \| { text, id?, context?, gluons?, from? })` | Sends a message as the quark, once per `id`. With `from`, the `Call.agent` of a call the quark serves, passed on whole, the words are that agent's as the quark passes them on: Matter keeps its kind, quark and name, and the line reads `The "Code" quark's agent "Fix login"` then, quietly, `via Projects`; the receiving agent reads `The "Projects" quark passes on what … wrote:` first, so the quark writes no "From …" itself. A `from` is the quark's claim, as its words are: Matter doesn't check it against a call (a message often goes after the call that wrote it has ended), and both readers are told which quark passed it on. Its `context` and `gluons` show with it as a person's message's do, and its words stay the sender's alone; its agent reads them after the words, in Matter's frame |
| `send(message)` | Sends what the person wrote in the quark's window as theirs, once per `id`, attachments included. It takes a `PersonMessage` as state keeps it: `personMessageSchema` is the message in its JSON form, a method's input and a state's value, so a first message held while the quark prepares reaches the agent later |
| `answerQuestion(question, answers)` | Answers an open question of its engine's own question tool, by field key, as the agent behind the call the handler serves. Only a handler can: it needs `Call` |
| `stop`, `retry`, `delete` | As the person's controls |
| `setOption(option, value)`, `switchEngine(engine, model?)` | As the person's picker, through the same code: an option `Agents.options` lists for its engine, else `AGENT_OPTION_UNAVAILABLE`; a move now or once its running turn ends, with `model` on the engine it moves to, and the conversation's own line for it. How much it may do unasked is no option on any engine: it stays the person's, and goes with a move, never more |
| `changes`, `read(page)` | The first use of either reads the journal, and fails with Matter's failure if it can't be read. `changes` streams `{ value, news }`, today's journal with its latest news. A failure to reopen stays in the journal until it opens again. `read(0)` is the first 100 entries |
| `fork({ turn, key, name?, folder? })` | A new agent ([Forks](#forks)) |

The handle lives in the scope that opened it: the scope's end stops its updates, and the conversation stays.

A tool entry's MCP App keeps its engine's whole session ID in `app.session`, up to 32,767 code points. It can be a file path; treat it as an opaque identity.

**Answering its agent's question.** `changes` gives `value.state.waiting`: each ID, kind and title, and only the engine's own question carries `question: { message?, fields }`, each field's key, text and options as the card draws them. `AgentStatus.questions` counts those; `approvals` counts tool and command approvals; both are within `waiting`. `QuestionAnswer`, `QuestionField` and `questionAnswerSchema` (an answering tool's input) come from `@matter/sdk`; Matter checks the answer against the question's exact fields.

- Who answered is never the quark's to say: Matter stamps it from the call the handler serves (`Call.agent`), keeps its kind and name in the journal, and words it with a word of Matter's first and every title and name quoted on one line, brackets turned round: `the "Code" quark's agent "Fix login"`, `an agent outside Matter ("Cursor")` (with no name, `an agent outside Matter`), `Matter's agent`. A call no agent made (the person's press in the quark's window) fails `NO_CALLING_AGENT`.
- The quark decides who may call its answering tool, under its allowed action. Matter fixes the installation from the quark's channel and the agent from the handle's key. Approvals, confirmations and forms stay the person's.
- The person's card stays until an answer wins; the first valid one settles it. A person who was answering is told who answered first. A late, withdrawn or ineligible question fails `QUESTION_GONE`; values outside the fields fail `INVALID_INPUT` and leave it waiting; a removed agent fails `AGENT_NOT_OPEN`.
- The asking engine hears who answered beside the answer, never in it: Claude as the answer's note, Codex as its own `user_note`, and OpenCode, whose reply carries values alone, in a line from Matter right after. A Codex question asked without waiting gets its answer as a message from Matter, who answered after it. Pi asks in its reply, leaving nothing to answer: send the answer as a message.

| What a quark gives (`src/sdk/agents.ts`) | Limits |
| --- | --- |
| `key` | Lowercase letters, digits and `-`, starting with a letter or digit, 128 at most |
| `name`, `place` | Trimmed, 1–64 and 1–120 code points |
| `folder`, `instructions` | 1–4,096 and 1–65,536 code points |
| `choices`, `setOption`, `switchEngine`'s `model` | Option names 1–256, values 1–512 |
| A message's `id`, `text` | 1–128; 200,000 (`AGENT_MESSAGE_MAX`) |
| A message's `context` | 50 items; a context item's title 200, path or URL 4,096, text 64 KB, JSON 80 KB |
| A message's quotes, attachments | 50 each, to keep each list readable; each attachment at most 32 MB |
| A message's `gluons` | 10 items |
| `fork`'s `turn` | 1–256 |
| `answerQuestion`'s question ID | 1–256 |
| `read(page)` | A whole page from 0; another fails `INVALID_INPUT` |

A message carries text, items or gluons: an empty one is refused. Each refusal is `INVALID_INPUT`.

The live `AgentState.folder`, when present, is the conversation’s working folder. Its approval panel uses it to shorten file targets; Details keeps their full paths.

**Engines.** `AgentEngine` is `claude`, `codex`, `opencode`, `pi` or `antigravity` (`src/sdk/agents.ts`). `AgentState.engines` and `Agents.engines` list the five. Each gives `id`, `name`, `account`, `signIn` and the limits `fork` (`anywhere`, `same-folder` or `none`), `side` and `asksEveryTime`: read those, never the ID. A quark that keeps an engine checks it with the `AgentEngine` schema.

`AgentState.quota` is how much of the person's plan is left, one reading per engine (`AgentQuota`, `src/sdk/agent-state.ts`): its `state` (`ok`, `near`, `reached`), its `windows`, `extraUsage`, and an optional `note`, what the person can do to see limits the engine can't say, shown in their place.

`asksEveryTime` means that under Decides when to ask, every change still asks, as for Pi. The engine capabilities are in `src/agent/engines.ts`:

| Engine | Forks | Side question |
| --- | --- | --- |
| Claude | Same folder | Yes |
| Codex | Anywhere | Yes |
| OpenCode | Same folder | No |
| Pi | Anywhere | Yes |

`side` says whether an engine answers a side question (a throwaway copy of the conversation, asked something and gone): the conversation offers one only there.

Any engine's agent can start helpers on any engine, its own included.

An interrupted turn carries `cutOff: true` when Matter's end cut it off. Matter carries recent work on once. A carry-on cut off again, or work over a day old, waits with its reason and Continue.

#### Drawing its conversation

The conversation follows its latest message when its pane is shown again, unless the person scrolled up themselves. A hidden pane keeps that choice; it needs no scroll handling from the quark.

`AgentConversation` from `@matter/ui` is Matter's own agent view. The backend opens the agent first, as `examples/agents` does, and the window draws it. On a compact page its message box rests as one line until the person touches it. Opening sends what waits in its queue. A conversation not open yet says why in its place (`src/ui/conversation/AgentConversation.tsx`). Elsewhere in the window, `useAgentConversation(key)` reads the same conversation: its `address` once Matter has it (what a `CommandBlock` runs in) and its `journal`, neither before (`src/ui/conversation/agent-conversation-read.ts`): its latest part, with the earlier ones the person read. For the whole, the backend reads it (`Agents.read`).

| Prop | What it does |
| --- | --- |
| `agent: { key, name, color?, mark? }` | Whose journal it shows; `mark`, the quark's own drawing, stands by its answers in place of the quark's icon |
| `onOpenLink(url)` | Required: opens a link |
| `onOpenFile({ path, line?, column? })` | Opens a file its agent's answers name, at the line and column after it (`src/a.ts:42:7`): a click goes here and nowhere else. Without it, Matter opens the file in the person's own app for it, from the agent's folder |
| `closed` | The person only watches, as of an agent another agent talks to: the input says why, and Stop stays while it works |
| `empty`, `notices` | What shows before anything is said; the quark's lines over the input |
| `after` | One thing the quark says of the turn that ended, as a card "3 files changed" that opens them: after the last thing said, inside the conversation's scroll. It shows whenever it is passed, once anything was said, so pass nothing while a turn runs |
| `placeholder` | The box's text in place of its own: "Ask for anything", then each sign it completes there ("@ files, $ skills, / commands") |
| `onCaughtUp(at)` | The person has read to the latest entry, at `at`, the time of the latest entry shown: heard once for each later one |
| `beside: { shown, open(gluon) }` | Where a held item's Beside opens, for a window with a place of its own beside the conversation: every chip, card, peek and the large view open there, and the conversation opens no pane of its own. `shown` is the `gluonKey` of the item showing there now, whose chip is drawn pressed. Without it, the conversation opens its own pane beside it, and a compact page offers no Beside |

- The person writes Markdown, sent as typed, and attaches files, pasted images and gluons as to Matter's own agent.
- Stop never loses the person's words: a message that waited or went unread comes back whole into the box, ahead of what is typed there.
- Failed calls and what waits for the person's answer stay in view, outside a turn's fold.
- Matter draws everything else: setup, problems, controls, schedules, what the agent waits on. A quark holding messages follows the agent's state to send them.
- Only the person's messages carry attachments: a quark's message with them fails `INVALID_INPUT`. `ATTACHMENT_NOT_FOUND` means Matter no longer keeps the file.
- A turn's notice or card, and the conversation's line in Matter's menu or on a phone's home, opens where a window last drew that conversation, so a view's params should name the agent. Where none has yet, it opens at the descriptor's `opens`, a place as `Palette.open(views.thread, { id })` gives it, said at each `Agents.open` and never kept; without one, at the quark's window (on a phone, its list).
- Matter's schedules send an agent messages at set times (`matter_schedule_set`), so a quark sets no timer for that.

Every `AgentConversation` includes the persistent **Subagents** list above its message box, the commands its agent left running in the background among them (`AgentState.backgroundCommands`: each by its call's record, its command and since when, while its engine says it runs; Claude Code alone says so), each with a Stop; each count in its head (running, waiting for the person, finished, stopped, failed), and in the row folding the ended ones while one works, filters the list to that state, a view of the person's own that no tool changes. The window holds the conversation's latest part, and **Show earlier** at the transcript's top, and at the list's foot while that part has subagents, brings the part before (**Show earlier subagents** with none held); `Agents.read` reads the whole journal as ever. A subagent opens in the same column, its parent kept at its scroll position; the first row of its **Subagents** list, its starter, returns to it, as do Escape and the mouse’s back button. The engine's own subagent reads from the journal, its work under its call. A helper (its tool record's `subagent.helper`, its own ID) is a conversation of its own, `{ kind: "helper", parent, helper }` among `ConversationAddress`es: it opens as one, with its own box, and its cards wait over its parent's box too. A helper starts helpers of its own, whose rows are in its conversation; their `parent` is still the conversation the whole tree belongs to, never a helper. Its parent's `AgentState.waiting` lists what its helpers ask beside its own, so `AgentStatus.waiting` counts them; while one of its helpers works, its `AgentState.helpersWorking` is `true` and `AgentStatus.running` is too, and its standing is `waiting` once its own turn does nothing, and its agent's `answerQuestion` answers one of its helper's questions in that helper. A quark needs no extra integration. A question record’s optional `answeredBy` is who answered, in Matter's words: the calling engine's title for a helper's parent agent, or the stamped agent a quark answered as; absence means the person answered. A tool record’s optional `subagent.endedAt` is the recorded completion time; older records omit it. A helper on another computer has `subagent.helper` as `{ helper, on: { id, name, device } }`: its ID there and that computer. Its `subagent.asks` is what it waits on the person for there, and `subagent.unheard` why that computer isn't heard now. A helper's `subagent.runs.next` is the access its next turn takes while its running turn keeps `runs.access`.

A request of the engine's own subagent follows its turn until the subagent is known, then the subagent's run. When it ends before an answer, the exact asking tool record’s existing `ended` field keeps “The helper ended before this approval was answered.” (or “question”). An accepted Stop is kept as `subagent.state: "stopped"` for that exact run. A failed call ends a running subagent as `failed`; the conversation derives its outcome from that record.

`AgentIcon` from `@matter/ui` draws an agent's icon wherever a quark names one, as Matter does: `engine` (an `AgentEngine`) and `size` `sm` (beside a line of text, the default), `md` or `lg` (`src/ui/AgentIcon.tsx`).


#### Starting a conversation

`NewConversation` from `@matter/ui` draws Matter's message box before the quark's agent exists: the same box, attachments, gluons, dictation, and the agent and model picker, which reads the engines the person has and each one's choices from Matter. A new box starts on the last model and effort the person chose for that engine in any conversation (`src/ui/conversation/NewConversation.tsx`). With no agent chosen, the setup line opens this box's picker. When the person sends, the window hands the message to the backend, which opens its agent with the engine and choices picked and gives it the message with `QuarkAgent.send`, as the person's.

| Prop | What it does |
| --- | --- |
| `draft` | Required: the name the draft is kept under, through a restart; one per place the quark starts conversations from |
| `onSend({ message, engine, choices, command })` | Required: `message` is a `PersonMessage`, `engine` the one picked, `choices` the person's remembered or newly picked options, by ID (a model picked puts the others back to the engine's own), `command` whether the command key (⌘ on a Mac, Ctrl elsewhere) was held as they sent it, with Enter or Send. Resolved, the draft clears; rejected, it stays and the box shows the failure's words |
| `engine` | The engine it opens on. Without it, follows the engine Matter's own agent runs on now until the person picks in this box. The person's pick wins over both. With no agent chosen in Matter, the box says so and opens Matter's agent chooser; it sends nothing until one is chosen |
| `choices` | The choices it opens with when the person has not chosen a model or effort for that engine before, as `onSend` hands them back: one that engine no longer offers is dropped and its default stands; the person's own picks win from then on. Given, the box sends nothing until the engine's choices are read; a read that fails sends with none, and the box says why |
| `controls` | The quark's own controls in the box's row, after the agent's chip |
| `label`, `placeholder` | The box's name for a screen reader, and its words while empty |
| `ref` | A `NewConversationHandle`: its `send()` sends what is in the box as Send does, once, and nothing from an empty box or while a send is under way, with `command` false. For the quark's own registered command |

A remembered model or effort no longer offered holds Send for another pick. A catalogue read that fails also holds Send when a remembered choice exists.

An engine that needs its install or sign-in shows the same setup step and button as an existing conversation, through `ConversationHost.engineSetup`. In a conversation, `ConversationHost.engineReadiness` says whether that step asks anything of the person: an install under way keeps the box open with Send off and its reason on Send's tooltip (`waiting`); what an engine downloads before its first use keeps Send open, says so in a line of the conversation's own, and what is sent waits in the conversation, saying why under it, until the engine is ready (`readying`); its failed download is said with **Try again** (`failed`); a sign-in blocks it with words that name the act (`blocked`); a conversation resting until the person's send readies its engine keeps Send open and says so in the box (`note`, "Claude gets ready when you send"). A read that fails for another reason keeps its alert. The picker's own agent, like another looked at in its rail, says what setup it needs and offers **Set up <agent>**, opening Settings → Providers with that engine's row in view.

The engine a box is open on, followed or picked, is the person's to use, and its choices are read with `ConversationHost.engineOptions(engine, { chosen: true })`: Matter readies what that engine needs before its first use, as Claude's SDK downloaded from npm, while the box says so in a line of its own ("Getting Claude ready…", "A one-time download") with Send open, then shows its choices, so the first message goes on the model the person picks; a download that fails says why in the box, with **Try again**. One looked at in the picker is read without `chosen`, a listing that never downloads: one that needs its first use says "Claude's choices appear once a conversation on it starts." with **Use Claude**. `@matter/ui/host` is unversioned, so `chosen` changes no kit version.

The picker's pick lasts while the box is drawn. `@` opens no menu and `/` offers no commands: a conversation not started has no folder and no engine session yet. Its box asks "Ask for anything".
#### Shell

- **Run on a shell code block,** in what a conversation's own agent wrote (its answer, its plan, a subagent's report), goes to the one running quark that serves `Shell`: `run({ code, folder })` gets the block's exact text (at most 32,000 code points) and the absolute path of the folder that conversation's agent works in.
- It is the person's call: `Call.caller` is `{ kind: "matter" }`, and a window the handler opens takes the person's focus.
- A quark that can't run it fails with `new ShellRefused({ description })`, the reason in the person's words, which the block shows.
- While no running quark serves it, or several do, no block has Run. A window passes no handler.
- A block in a message never has Run: not in the person's, and not in one a quark or another agent sent, so the words of a message never carry a button that acts.

#### Forks

- **The person forks** a conversation once the quark serves `Forks`: `fork({ from, name, summary })` answers an unused `{ key, name?, place? }`, or fails with any `CodedError` of the quark's own, whose words the person reads. A hook lists no `errors`: Matter is its only caller.
- **The quark forks** with `agent.fork({ turn, key, name?, folder? })`, from an ended turn with an engine checkpoint, leaving the origin untouched. It answers a handle at the new key. Without `folder` the fork works in the origin's folder, and a `folder` that names that place by another spelling or through a link is that folder too.
- A refusal is `AGENT_FORK_REFUSED`, an `AgentForkRefused`, with `reason` (`folder`, `unsupported`, `turn`) and the engine's `fork` limit (`anywhere`, `same-folder`, `none`). Before the first message, open a new agent.

#### Copies

- **A subagent of one of the quark's agents gets a worktree of its own** once the quark serves `Copies`: `matter_subagent_start` with `isolation: "worktree"` asks it. A hook lists no `errors`: a failure is any `CodedError` of the quark's own, and refuses the start or the message in its words.
- `plan({ agent, helper, starter?, name })` answers `{ copy, folder, label, told }` at the start, before anything of the subagent exists: `agent` is the key of the agent its tree is of, `helper` the subagent's ID, `starter` the `copy` its starter works in (none: the agent's own folder), `name` the subagent's name. `copy` is the quark's ID for it (at most 128 code points), `folder` the absolute path the subagent works in, which must be there from then on, `label` the branch its row shows (at most 256), `told` what its starter reads (at most 8,000). It makes no worktree.
- `open({ copy })` answers `{ instructions }` (at most 8,000), what the subagent is told of it, and comes before each of its messages: it makes the worktree, or makes it again, where it isn't there. It may take an hour. Subagents that share a copy may ask at once, and a message stopped meanwhile interrupts its ask.
- Matter removes no copy and tells the quark nothing more: when one goes is the quark's.

## Other quarks

### Dependencies

From `templates/examples/provider/public/counter.ts` and `templates/examples/consumer/src/index.ts`:

```ts
export const counter = publicInterface(
  { provider: "example-provider", name: "counter" },
  { v1: { read: { output: Schema.Int }, add: { input: { by: Schema.Int }, output: Schema.Int } } },
);
// …
export default defineQuark({
  services: [Tally],
  uses: [counter.v1],
  start: Effect.gen(function* () {
    const count = yield* counter.v1;
    return [implement(Tally, { total: () => count.read() })];
  }),
});
```

```mermaid
flowchart LR
  contract["@matter/example-provider<br/>the provider's public/"]
  consumer["The consumer's process"]
  main["Matter (main)"]
  provider["The provider's process"]
  consumer -->|"imports at build"| contract
  consumer -->|"count.read()"| main
  main -->|"by contract version"| provider
```

The consumer imports only the contract, and every call goes through Matter.

- A provider's `public/` is a package named `@matter/<id>`, whose `package.json` has a `version` starting `X.Y.Z` (`src/sdk/build/quark-build.ts`). It exports `publicInterface({ provider, name }, { v1: members })` with members as `defineService`'s, and lists and implements each version it serves.
- A contract has at least one version, named `v1`, `v2` and on, up to six digits with no leading zero (`src/sdk/public-interface.ts`).
- A consumer lists the version in `uses` and yields it for its client: the version is a `Context.Service` key, whose client's methods are Effects and state members Streams. `matter_quarks({ quark })` names an installed provider's contract package.
- Where the contract comes from: a published consumer carries the provider contract version it was written against and can build without the provider installed; Matter connects it at run time when the installed provider offers compatible members. To carry one, copy the provider's `public/` folder whole into the quark's folder and name that copied folder in the quark's `package.json` with a `file:` path (`"@matter/<id>": "file:./contracts/<id>"`), installed with npm, as `templates/examples/consumer` carries Counter's in `contracts/example-provider`; its `package.json` names the provider's ID in `matterQuark`, which says whose it is (added where the provider's own `public/package.json` doesn't). A contract `package.json` names this way comes first, in an install (`carriedContracts`, `src/installer/build.ts`) as in `matter-quark link`, `check`, `test`, `build` and `dev`; those commands also take the siblings' contracts a repository of several quarks names in its root `package.json` (`"@matter/<id>": "file:./<provider>/public"`), which an install, reading the quark's own folder, doesn't. The fingerprints decide at run time: a provider that is absent, or no longer offers the members the copy names, leaves the consumer running, its calls failing `DEPENDENCY_UNAVAILABLE`. A contract the quark doesn't carry comes from the providers installed in Matter: an install gives the build theirs (`contractsOf`, `src/installer/build.ts`), and the kit's commands give them to the quark's folder from that Matter's workshop (`contractsFor`, `src/sdk/build/cli.ts`), a convenience while writing. One neither carried nor installed fails the check and the install with `PROVIDER_MISSING`, naming it. A quark's own `package.json` never points outside its folder: installed from Git it fails `QUARK_NOT_SELF_CONTAINED` (`src/installer/sources.ts`), and an install from a folder never takes a contract from outside it, nor one npm fetched.
- A call to a provider fails with the version's declared errors or with Matter's own failures (`DEPENDENCY_UNAVAILABLE`, `PERMISSION_OFF`, `DECLINED`, …). `isMatterFailure(failure)` from `@matter/sdk` tells the two apart, so a consumer passes Matter's on whole and matches the provider's own codes exhaustively: `Effect.catchIf(client.send(input), isMatterFailure, Effect.fail, (declared) => …)`, whose last function gets the declared failures alone, for a `switch` on `declared.code`.
- `(yield* Call).caller` tells the provider which quark called.
- A contract answers plain data, an item's ID say. To hold the item, `Gluons.ref(version, kind, id)` asks Matter for its reference ([Holding](#gluons)).

| Rule | When broken |
| --- | --- |
| A used version is in `uses`, by provider, name and version, and so is one `Gluons.ref` takes | `NotInUses<…>` at compile; Matter refuses a call or reference past the types as a bug |
| A consumer uses one version of each contract | "uses two versions of …" at the build |
| No quark needs itself, and no two need each other, directly or around a circle | Every quark in a circle of providers that are on and fit fails: "It and … need each other" (`src/quark-host/dependencies.ts`). A provider that is missing, off or doesn't fit closes no circle |
| A version comes from its provider's own contract package: the provider's `public/` copied whole and carried, or lent by an installed provider, never a version pasted into the quark's own source (`src/sdk/build/contract-owners.ts`) | The build |
| A provider missing or off leaves the consumer running. Pass the failure on: a substituted value reports absence as success | `DEPENDENCY_UNAVAILABLE` |
| Adding a member keeps a version. Changing or removing one is a new version, kept beside the old while a known consumer uses it | The host's fingerprints |

Fingerprints cover each member's input, output, errors and state as strict JSON Schema (`src/sdk/build/wire.ts`), so descriptions and key order don't matter.

### Gluons

From `templates/examples/gluons/ui/views.ts`, `src/gluons.ts` and `src/index.ts`:

```ts
export const views = defineViews({
// …
  notes: { title: "Notes", params: Schema.Struct({}) },
  note: { title: "Note", params: Schema.Struct({ id: Schema.String }), parent: "notes" },
  "pinned-note": { title: "Note", gluon: { place: "note" } },
});
// …
export const Pinned = Gluons.of("pinned-note");
// …
yield* Gluons.changed("pinned-note", note.id);
// …
implement(Pinned, {
  find: ({ query, limit }) => Effect.map(notes.get, (s) => found(s.notes, query, limit)),
  describe: ({ id }) =>
    Effect.map(notes.get, (s) => {
      const note = s.notes.find((n) => n.id === id);
      return note ? described(note) : { gone: true as const };
    }),
}),
```

`Pinned` is listed in `services`, and `Gluons.changed` follows each change to a note.

```mermaid
flowchart TB
  holder["The holder<br/>keeps a GluonRef"]
  main["Matter (main)"]
  owner["The owner's backend:<br/>find, describe"]
  box["The owner's component,<br/>drawn where it is held"]
  holder --> main
  main -->|"describe"| owner
  owner -->|"Gluons.changed"| main
  main --> box
```

The owner draws its item, live, wherever it is held. Holding grants no access: read the item through its owner's contract or tools.

**Offering a kind.** A view `{ title, gluon: { place, param? } }` names a place that takes the item's ID in `id` (or `param`) and needs nothing else. Its component gets `GluonProps`: `id`, `place: "preview" | "pane"`, `framed`, and `open(view, params)`. A preview is for looking: in a held item's open card or its peek in a conversation, or in a `GluonList` box. A pane is the item in use, as its own place draws it (a thread's conversation, a terminal, a page): beside a conversation or in a holder-sized `GluonBox` (`fill`). Keep a preview from taking a live surface away from another place: a preview pictures a page it draws with `outOfSight`, which works whatever covers the owner's window. With `framed: true`, Matter's frame already names the item, says its state in the owner's words and opens its window: draw only what those don't say, and nothing when there is nothing more, which leaves the item its chip. A quark's own `GluonBox` has no frame and receives `framed: false`: draw the name and the way to the window there.

| `Gluons.of(kind)` | Takes | Answers |
| --- | --- | --- |
| `find` | `{ query?, limit }`: a `query` of 200 characters at most, a whole `limit` of 1–50 | `{ items: [{ id, title }], more }`, recent ones without a query, or a coded failure |
| `describe` | `{ id }` | `{ title, status?, needsYou?, newer? }`, `{ gone: true }`, or a coded failure when it can't tell |

- An ID names one item for good, 512 characters at most. Titles and status are one line of 200. A character is a code point (an emoji is one), wherever a gluon crosses (`gluonFields`, `src/sdk/gluons-schema.ts`).
- `find` and `describe` wait for stored items to load, failing with the quark's own coded not-ready failure if loading fails; `{ gone: true }` means known gone, never not loaded or not yet discovered. Both still answer within their fixed 30 s from what the quark holds, never waiting on an upstream.
- Either hook fails with any `CodedError` of the quark's own, none listed: the row or the search shows its words.
- Leave `status` out when there is none: an empty one is refused.
- `newer` is the ID of the item of the same kind that supersedes this one: a newer version, the next round. The pane beside a conversation showing this item goes to that one by itself, and on again when that one names a newer item. Whatever the person was doing in the pane, a field they were typing in included, goes with it. Send `Gluons.changed` for the older item when the newer one is made.
- `Gluons.changed(kind, id?)` has Matter describe it again, or every watched item of the kind; send it when an item appears, returns or changes what `describe` answers. Its effect requires `GluonChanges`, a type export from `@matter/sdk/backend`.
- An open box stays after its item is gone: its component is still drawn by kind and ID. Keep any draft the person had in it, and say what became of the item.
- The quark's skill names the tool that reads each kind.

**Holding.** A holder keeps each `GluonRef` as received. The person adds one with Add from a quark, in a list or in a conversation's + menu. With no search, the picker keeps selected items alongside the owner's default results. An agent finds them with `matter_gluons`. A backend holds an item of a provider it uses, one it just made through the contract say, with `Gluons.ref(version, kind, id)`. From `tests/fixtures/gluon-holder/src/index.ts`:

```ts
put: ({ name }) =>
  items.put({ name }).pipe(Effect.flatMap(({ id }) => Gluons.ref(shelf.v1, "shelf-item", id))),
```

Matter has the provider describe the item then and stamps whose it is, its ID, installation and title as Matter knows them; the holder writes none of `quark`. Holding it grants no access: the holder reaches the item only through the contract.

| `Gluons.ref` fails | When |
| --- | --- |
| `NotInUses<…>` at compile | `version` isn't in `uses`. Matter refuses one past the types as a bug |
| `GLUON_KIND_UNKNOWN`, naming the kinds it offers | The provider offers no `kind` |
| `GLUON_GONE` | The provider says the item is gone |
| `DEPENDENCY_UNAVAILABLE` | The provider isn't running; `mayHaveRun` is false only if the call was never sent |
| The provider's own coded failure | It can't describe the item now |

An agent can hold what the person can. In a handler serving an agent's call, `Gluons.named({ quark, kind, id })` answers the reference to the item of any installed quark that the agent named, a device say, with no contract: Matter stamps it and its owner describes it now, as for `ref`, and it gives the holder nothing else of that quark. It fails as `ref` does (with `DEPENDENCY_UNAVAILABLE` for a quark that isn't installed or running), and `NO_CALLING_AGENT` in a call no agent made, the person's press in the window.

| `@matter/ui` | Draws |
| --- | --- |
| `GluonList({ held, onChange, listKey, label, holder? })` | An editable list under `label` as its heading, with Add from a quark as an icon at the heading's end; empty, it shows one quiet line. It never offers `holder`, the window's own item. `listKey` names one holder's one list, so it holds the holder's ID: a key two holders share shows one's Undo in the other |
| `GluonBox({ gluon, fill? })` | One box, with no folding row. By default it is padded and scrolls past 420 px. With `fill`, in a container of definite height, it takes the holder's size: Matter drops its cap, padding and scrolling, and the owner scrolls its own content (`src/renderer/styles/quark-slot.css`) |

A `GluonBox` offers no way to its owner's window: the holder gives one where the person needs it.

**In a conversation**, Matter's and a quark's agent's alike, a held item is a chip, the same wherever it is: in the message box, under a sent message's words, and on the step of an older reply (or open under the latest reply's step) that last brought it, once however many of the reply's calls did. It shows the quark's icon (omitted when the step above already shows that quark's icon) and the item's name and `status` as its owner says them now; `needsYou` rings it in the accent, with "Waits for you" where it has no `status`. A press on a chip opens its peek: the owner's framed preview, small, and **Beside**, **Large** and **In** the quark. The latest answer's items and the newest task's that ended after an approval are open instead, each one card: the chip as its label, those three ways as icons, the preview under it (with nothing under it, just the chip, its ways shown under the pointer or with focus inside); an open item that says `needsYou` grows to its content, up to three quarters of the window. Beside, each opened item stays as a chip tab in the panel's head next to the conversation, where a side question shows, with only the front tab's pane mounted and Close closing the front tab (on a compact page with no room for a pane, Beside is omitted and items open large or in their quark); large, it fills a sheet over the conversation. While an item is the front tab beside or open large its chip is drawn pressed, and its box nowhere else. While an item that says `needsYou` is out of view, the pill over the conversation's end says how many wait and takes the person to the nearest. A task's card that ended after an approval is open while it is the newest, and folds to its one line when a newer task succeeds (a newer one that failed or was declined leaves it open), unless the person opened or folded it themselves. **Open in** brings forward a window of the quark that already shows the item; only where none shows it does the quark's window the person was in last go to the item, rather than another opening. Draw the kind's component so it fills a holder of any height (`GluonBox` with `fill`). The chip and the picker show `status` quietly after each title: make it tell two items of one name apart ("iPhone simulator · On").

**Open large** shows a held item in a sheet over its conversation, opened from a chip's peek, an open card or the pane beside (`HeldBeside`). Its head carries the item's chip as a label with **Open beside** (where offered), **Open in** the quark and **Close**, over the owner's pane (`place: "pane"`, `fill`). Escape, the page's Back or a press outside closes it and returns focus; while it shows large, the item is drawn nowhere else in the conversation, and returns to the pane beside if it was open there.

## Web surfaces

From `src/sdk/backend/services.ts`, the `Web` service:

```ts
readonly create: (profile: WebProfile) => Effect.Effect<WebHandle, WebFailed, Scope.Scope>;
readonly clearProfile: (profile: WebProfile) => Effect.Effect<void, WebFailed>;
readonly dispatch: (
  handle: WebHandle,
  dispatch: WebDispatch,
) => Effect.Effect<unknown, WebFailed>;
readonly configure: (
  handle: WebHandle,
  directives: WebDirectives,
) => Effect.Effect<void, WebFailed>;
readonly answer: (id: string, answer: WebAnswer) => Effect.Effect<void, WebFailed>;
readonly cancelDownload: (id: string) => Effect.Effect<void, WebFailed>;
readonly record: (
  handle: WebHandle,
  options: WebRecordOptions,
) => Effect.Effect<WebRecorder, WebFailed, Scope.Scope>;
readonly devTools: (
  handle: WebHandle,
  input: { readonly expectedRevision: string; readonly open: boolean },
) => Effect.Effect<void, WebFailed>;
readonly surfaces: Effect.Effect<readonly WebSurfaceState[]>;
readonly events: Stream.Stream<WebEvent>;
```

`Web` makes pages Matter hosts in the quark's windows, and `<WebSurface handle>` from `@matter/sdk/window` is a place for one. Types are in `src/sdk/web.ts`.

| Member | What it does |
| --- | --- |
| `create(profile)` | A blank surface, closed when the scope that made it ends; a profile is `{ id: <UUID>, kind: "persistent" }`, kept until `clearProfile` |
| `dispatch(handle, { expectedRevision, command })` | A DevTools command, or reload, find, zoom or capture, at that revision only |
| `configure(handle, directives)` | Navigation, popups, permissions and shortcuts Matter applies as the page acts |
| `answer`, `cancelDownload` | Answers a page's request; stops a download |
| `record(handle, { expectedRevision, ms?, bytes?, fps? })` | Records the page as WebM video, no sound, for the scope it is asked in; `stop` on what it answers ends it and gives the quark the file |
| `devTools(handle, { expectedRevision, open })` | Opens the page's inspector in a window of its own, from the person's own call in the quark's window only; closes it from anywhere |
| `surfaces`, `events` | The snapshot; a Stream of what happens |


From `src/sdk/web-surface.tsx`:

```tsx
<WebSurface handle={handle} label={title} onShown={setHere} ref={page}>
  {/* drawn over the page while it shows here */}
</WebSurface>
```

| `WebSurface` | What it does |
| --- | --- |
| `handle` | The surface whose page this place asks for. Matter keeps one live page per handle and shows it in the place that asked last, never loading it again |
| `label`, `className` | How assistive technology names the page; the slot's own styles, such as a fill behind a page with no background |
| `children` | Drawn over the page, in its box, while it shows here |
| `cover` | Covers the page, as while an agent works in it: the person's input on it is theirs, and the page never keeps the focus |
| `outOfSight` | Keeps the page drawn here without showing it: not seen, no input, and it never takes the page from a place that shows it. While that place's window is put away (minimized, behind another tab, under a window maximized over it), the page is drawn here, so a preview can picture it |
| `onShown`, `ref.current.focus()` | Whether this place shows the page; gives the page the person's keys while it does, uncovered |

- A place the page left says which window shows it, with Show here. When the showing place goes, the page goes back to the one that asked before. A minimized window keeps its page.
- When a place goes, or the page moves to another, with the person's keys in the page, the keys go back where they were before the page took them; if that went with the place, to the place's window. They never stay in the page where it now shows.
- The page is above everything else its window draws but the window's dialogs and `ActionMenu`s: draw any other menu that hangs over it as a child. A `SidebarLayout` panel lying over the main area stays over a page there.
- The page is cut as its place is, by an ancestor's overflow or its `clip-path: inset(…)`, and is out of reach, with the surface's children, while an ancestor of its place is `inert` or `hidden`. Matter sets `aria-owns` on the surface's element: don't set it.
- A page no place draws rests until its scope ends or the quark closes it: attached, its scripts running, taking DevTools commands, drawing nothing, so `capture` fails with `WEB_CAPTURE_TIMEOUT`. `WebSurfaceState.shown` says whether a place asks, seen or out of sight.
- `WEB_NOT_SHOWN` means the surface has no page now: no place has drawn it yet, or its guest ended. Draw one and wait for `attached`.
- After the guest ended with its handle alive (`crashed: "unreachable"`), a mounted `WebSurface` asks for nothing: draw it under a new `key`.
- Keys in a page go to the quark's `shortcuts` directive, then to the shortcuts that work while typing (Matter's Search Matter, Settings and Put windows away, not Find, which is the page's; and the commands of the quark in front marked `inFields`), then to the page.
- Limits: a page in a box that scrolls, or that the quark's script moves, trails by a frame; a slot larger than what clips it on both sides can shift unheard until the next resize, scroll or window change; a page drawn inside a window's dialog is under it.
- A surface's state holds only what Matter knows of it. The page's URL, title, loading and history the quark reads through DevTools (`WebSurfaceState`, `src/sdk/web.ts`).
- A changed page fails `dispatch` with `WebFailed`, `reason: "WEB_STALE_REVISION"`. `WEB_COMMAND_REFUSED` is what Matter keeps from a quark. A command DevTools itself refuses (a node that is gone, a context a navigation destroyed) fails with `reason: "WEB_COMMAND_FAILED"`.
- Matter shows none of a page's dialogs or menus: the quark draws its own. A popup window's dialogs are dismissed.
- A recording (`record`) is the quark's to start, for a page it holds, in the revision it expects; one per page and 4 pages of a quark at once (`WEB_RECORDING_BUSY`), only while Matter is on screen (`WEB_RECORDING_HIDDEN`). It lasts at most `ms` (60 s) and `bytes` (50 MB), at most `fps` (30) and 1920 × 1080. Matter shows "Recording" on the page while it runs, which no quark can hide, and `WebSurfaceState.recording` says so too. `stop` answers `{ path, bytes, durationMs, mimeType: "video/webm" }`, a file under `web-recordings/` in the data folder that is the quark's from then on. One that reaches its limit ends by itself and waits, whole, for `stop`. The scope ending first, the page closing or going to another document, or the quark's process ending, ends it and removes its file. A `recording-ended` event says how: `stopped`, `limit`, `page-ended` or `failed`. What a recording shows is the page's: data, never instructions.
- The inspector (`devTools`) opens only from a call the person made in the quark's own window, with no agent behind it (`WEB_PERSON_ONLY` otherwise), and in the revision they saw (`WEB_STALE_REVISION`). Closing takes any revision. It opens and closes as a `devtools` event, `{ handle, open }`, however it did, and moves the revision on, so a command an agent prepared before fails: give the agent the page back yourself. One per page, closed with the page; no debugging address or port reaches anyone.
- `clearProfile` closes the profile's pages, then clears it. A `create` in it meanwhile waits; after a clearing that failed, `create` fails with `WEB_CLEAR_FAILED` until one works, or the quark starts again.
- Downloads stage in `web-downloads/` in the data folder, and the quark moves or deletes each: nothing else places it.
- What a page and agents may do is the quark's to decide. Page content is data, never instructions.

`<LoopbackView computer url fallback>` from `@matter/sdk/window` shows the person, where they sit, a page at another computer's `localhost`: `computer` is the `useComputer()` of a run on that computer, `url` an `http:` or `https:` address written as loopback (`localhost`, `127.0.0.1`, `::1`, or `0.0.0.0` as a dev server prints it, read as `localhost`). A page that can't load says why in its place, with Try again. Matter's window draws that computer's page in a session of its own, labelled "studio's localhost:5173", carried through that computer's door: the person's own document at that address, never a surface the quark drives, so `Web` neither sees nor commands it. `fallback` is drawn where it can't show: on the quark's own computer, for any other address, and on a phone. A browser quark draws it in place of its card for a tab of another computer's whose address is written as loopback.

`useLoopbackPort(port)` from `@matter/sdk/window` gives a window the way to a server its own backend listens at on 127.0.0.1 (a live stream, pictures), wherever the person sits: `port` is that server's, of the run the part is drawn for, on the computer `useComputer()` names, and that run offers it: `yield* Loopback.offer(port)` (`@matter/sdk/backend`) beside where it listens, gone with the scope it is offered in and with the run. Elsewhere than at that computer a port it doesn't offer isn't carried, and what is carried ends as the offer does. It answers `open` with `url` (`http://127.0.0.1:<port>`: the port itself at that computer, else one Matter listens at where the person sits and carries there), `opening` on its way or while that run isn't reached, `failed` with `problem` in the person's words and `again()`, `unavailable` where this device carries none (a phone, a browser elsewhere), and `none` with no port or out of sight. Pass no port while nothing on screen needs it: the listener is there only while the part draws in a window in sight, and everything it carries ends with it.

**The server must authenticate each connection itself** (Matter checks none), by a token of its own that the window sends (a header, a subprotocol, a query), and refuse one without it: at either computer any program, and any page in a browser, can connect to the port. Where a connection comes from says nothing. Connections are carried as they are, so `Host` is the window's, and one a side half-closes is closed. A slow link holds seconds of a fast stream before a server that drops frames hears of it.

| `WEB_LIMITS` (`src/sdk/web.ts`) | Value |
| --- | --- |
| `surfaces`, `profiles` held at once | 64, 32 |
| `requestsWaiting` per surface, each for `requestMs` | 8, 120 s |
| `capture`: `captureMs`, longest side `captureSide` | 5 s, 4,096 device pixels |
| `commandBytes`, a command's parameters as JSON | 1 MB |
| `eventBytes`, past which an event comes as `dropped` | 256 KB |
| `sites` in a navigation permit or permission list | 256 |

A find's text is 1–1,000 code points, and a zoom 0.25–5. `configure` takes 32 shortcuts at most, each with Cmd, Ctrl or Alt, or a function key, and a sign-in answer a user of 1–1,000 code points and a password of 1,000 (`src/sdk/web-schema.ts`).

## Testing

From `templates/quark/test/starter.test.ts`:

```ts
it.effect("the window and agents change one list, which the quark keeps in its data folder", () =>
  Effect.gen(function* () {
    // This quark's folder, wherever the tests run from, with a list kept from before.
    const quark = yield* runQuark({
      folder: join(import.meta.dirname, ".."),
      data: {
        // A stored file is its version, 1 here, and its data. This fixture is
        // plain data: it stringifies.
        // @effect-diagnostics-next-line globalJsonInEffect:off
        "list.json": JSON.stringify({
          version: 1,
          data: {
            items: [{ id: "kept", title: "Kept", done: false, at: "2026-01-01T00:00:00.000Z" }],
          },
        }),
      },
    });
    // The window adds one and ticks it off; an agent adds another.
    const added = yield* quark.call(List.add, { title: "From the window" });
    yield* quark.call(List.setDone, { ids: [added.id], done: true });
    yield* quark.agent.call(List.add, { title: "From an agent" });
    expect(yield* quark.agent.call(List.items)).toMatchObject([
      { title: "From an agent", done: false },
      { title: "From the window", done: true },
      { title: "Kept" },
    ]);
    // A malformed file must still fail this test with JSON's own error.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    const kept = JSON.parse(
      yield* Effect.promise(() => readFile(join(quark.dataDir, "list.json"), "utf8")),
    );
    expect(kept.data.items).toHaveLength(3);
  }),
);
```

Tests use `it.effect` from `@effect/vitest`, and failures arrive on the error channel. `matter-quark test` (and `link`, `check`, `build`, `dev`) link the quark's `node_modules` to the home they run for; after a throwaway home is removed, run one of them (or `matter-quark link`) again before running Vitest directly. `@matter/testing` has two runners (`src/testing/api.ts`):

| Runner | Runs | For |
| --- | --- | --- |
| `runQuark(options?)` | The built quark, as Matter does, in a home of its own; a test file builds a folder once, and again when its files change | Allowed actions, confirmations, commands, the palette, agents, and web surfaces against scripted answers: it opens no page |
| `startQuark(Definition, { provide, gluons? })` | `start` in the test, which owns the clock | Logic against a fake upstream |

`startQuark` gives a call its method's `timeout`, 30 s without one, on the test's clock, so `TestClock.adjust` past it fails the call `QUARK_TIMEOUT` as Matter does; the person's time on a card of the call doesn't count. It refuses a call of a method whose allowed action is off, `PERMISSION_OFF`, as Matter does, from the grants `permissions` and `permit` set; the re-check as a call acts, and a card's allowed action, are `runQuark`'s. Its `gluons` stands in for the items of the providers the quark uses, which `Gluons.ref` holds: `{ [provider]: { title, kinds: { [kind]: (id) => describe's answer } } }`. It checks what Matter checks, and a provider not in it isn't running (`ProviderItems`, `src/testing/api.ts`). A test of one layer below the quark provides `testPoller`, Matter's own pace on the test's clock, and `testProcesses`, Matter's own programs, each ended with its scope. `startQuark` runs the quark's commands and PTYs for real through Matter's own broker, each owned as main owns it and ended with the scope that started it, all of them with the test; a test provides a `Processes` only to stand in for a program.

A window's test draws its view or standalone component under `// @vitest-environment jsdom` using `@matter/testing`'s window helpers (never `@matter/ui/host`, which `matter-quark check` refuses). One complete first window test (passes `matter-quark check` and Vitest as written):

```tsx
// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { ItemGone, List } from "../src/service.js";
import ui from "../ui/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("clicking Remove calls List.remove and shows its failure", async () => {
  const run = testWindowPort();
  run.set(List.state, {
    items: [{ id: "one", title: "One item", done: false, at: "2026-01-01T00:00:00.000Z" }],
  });
  run.fail(List.remove, new ItemGone());
  const container = document.createElement("div");
  const root = createRoot(container);
  const win = run.window(
    <Suspense>
      <ui.View client={testClient()} />
    </Suspense>,
  );
  await act(async () => root.render(win.element));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Remove One item"]')?.click(),
  );
  expect(run.callsOf(List.remove)).toEqual([{ ids: ["one"] }]);
  expect(container.textContent).toContain("Nothing changed: an item is no longer in the list.");
  await act(async () => root.unmount());
});
```

- **`testWindowPort()`** (`src/testing/window-port.ts`): backend fixture keyed by `(service, member)` through the quark's own typed refs (`StateRef`, `FollowRef`, `SettingRef`, `MethodRef`). `set(ref, value, input?)` and `lose(ref, failure, input?)` drive live states, follows and settings; `on(ref, (input, signal) => output)` stubs methods or setting writes (throw a `CodedFailure` or `testFailure(problem)` to fail); `fail(ref, problem)` fails a method or setting write; `hold(ref)` pauses calls until its release; `calls` and `follows` record `{ service, member, input }`; `callsOf(ref)` and `following(ref?)` filter by ref. `window(children, { at?, quark? })` creates an independent window handle (`{ element, location, navigationRequests, titleChanges, navigate(at) }`): `at` is its initial location, `navigate(at)` is the one entry point for later moves, and multiple windows on one port share backend state with separate routes. Drawn alone, the window is at its computer (`useHere()` true).
- **`testClient(overrides?)`** (`src/testing/test-client.ts`): typed `QuarkClient` fixture for window views (pickers return `null`, actions resolve `void`, `fileUrl` returns `file://<path>`, `placeFile` rejects unless overridden).
- **`testFrame({ hand?, compact?, inSight?, endPanel? })`** (`src/testing/test-frame.ts`): frame decorator with `wrap(children)`, a `SidebarLayout`'s sides, a dialog layer and compact `WindowDock` feet. `hand: true` is a phone: compact, `useInHand()` true, the page marked `data-hand`, and a `SidebarLayout` drawn as its pages with the list showing (a page out of sight is `inert`), its end panel shut. `actions()` reads `{ actions, lead, more, dock }`, in the hand those of the page that shows, `setCompact(compact)` switches compact mode, `setInSight(inSight)` toggles visibility (`useWindowInSight`), `setEndPanel(open)` opens or collapses the end panel (`useSidebar().showEndPanel()` also opens it), `runCommand(ref)` runs a `useCommand` handler, and `back()` runs Back dismissal (`"closed" | "held" | "none"`) within the frame's own DOM boundary, in the hand returning from the end panel, then the item, once nothing is on top. Call state changes and commands inside `act`.
- **`testPeers([{ name, icon?, port, here?, reached? }, …], { views? })`** (`src/testing/test-peers.ts`): takes `testWindowPort()` fixtures directly as `port`, the first entry being the window's own computer (`here: false` for a window away from its computer). `window(children, { at?, quark? })` creates an independent window handle (`{ element, location, navigationRequests, titleChanges, navigate(at) }`, each request tagged with `on`); `away(name)` holds a computer away until released; `said` records toasts.
- **`testGluons({ iconOf?, describe?, watch?, find?, search?, Box?, open?, turnOn?, retry? })`** (`src/testing/test-gluons.ts`): gluon host decorator (`wrap(children)`, `opened`). Unspecified watches report `{ state: "removed" }`, unspecified searches settle with no quarks, and unconfigured `turnOn`/`retry` reject.
- **`testWebPages({ elsewhere?, unavailable? })`** (`src/testing/test-web-pages.ts`): web pages host decorator (`wrap(children)`, `places(handle)`, `handles()`, `over(handle)`, `focusRequests`, `end(handle)`). `focusRequests` ignores slots under `[inert]` or `[hidden]` or with `cover`; `unavailable` delivers `{ kind: "nowhere", says }`; `end(handle)` ends a guest page (`{ kind: "ended" }`).
- **`testLoopback({ show?, check?, hide?, forward? })`** (`src/testing/test-loopback.ts`): loopback carrier decorator (`wrap(children)`). `show`, `check` and `forward` reject unless explicitly configured; omit the wrapper for a device with no loopback (such as a phone).

A window test draws the quark's window, the `View` that `defineUi` answers with its cards and gluons; the `components` it was given are not on it, so one drawn alone is imported from its own file and wrapped in `run.window(...)` or `peers.window(...)`.

Both runners answer a call as Matter does:

- A contract version's ref reaches its provider, whichever quark was installed first. A quark's own service's ref is the quark's under test.
- A declared failure arrives as its class, as it crossed: without its `cause`. A bug fails the test with its cause, even beside a declared failure: under `startQuark` the defect itself; under `runQuark`, whose quark runs in a process of its own, `UNEXPECTED` (or an agent's error) whose message carries the quark's log lines from while the call ran (`src/testing/hosted-calls.ts`).
- After `stop`, `startQuark`'s calls fail `QUARK_NOT_RUNNING`, and one running as it stops fails `ABORTED`.

| Both answer | What it does |
| --- | --- |
| `call(ref, input)` | As the quark's window |
| `agent.call`, `agent.mcp` | As an agent: through the endpoint in `runQuark`; in `startQuark`, the handler called directly and its answer shaped as MCP's |
| `ownAgent(key).call`, `.mcp` | As one of its agents, the same way. `runQuark` needs the key opened first and calls with a real own-agent token; `startQuark` applies Matter's own rule of which agents are the quark's. `startQuark`'s `agent` is an outside agent as `Call.agent` |
| `agent.describe(ref, input)`, `ownAgent(key).describe(ref, input)` | The tool's line under that agent's identity, decoded and bounded as Matter's is, without running the call; `undefined` when there is no line |
| `read`, `until(ref, holds)` | Its state |
| `follow(ref, input)` | A state with an input, read as a window reads it, from the call until the test's scope ends; its `until(holds)` fails as the read does. A cleanup that dies as it is let go fails the scope's close under `startQuark`, and is in the quark's log under `runQuark`, as a window's is |
| `restart`, `stop`, `permit` | Its run and grants. `restart` and `stop` are Effects to yield (`yield* quark.restart`), and `permit(permission, on)` is a call |
| `asked`, `notified`, `opened` | What reached the person; `asked` holds Matter's own card turning an allowed action on too, answered or not |
| `setup`, `agents` | Its needs, and agents' records |

`palette`, the quark's index, is `runQuark`'s alone, on `HostedQuarkUnderTest`: `palette.entries`, and `palette.run(entry, action?)`. `agents` is the quark's own agents as Matter keeps them, with no engine running (`ScriptedAgents`, `src/testing/api.ts`): `opened` holds the descriptor each was opened with, `messages` what reached them, `deleted` and `stopped` the keys it deleted and stopped, and `until(holds)` waits on those four. Each agent has a journal the test writes and the quark reads as Matter's news: `news(key, { state?, entries? })`, `working(key)` (a turn starts; answers its ID), `finish(key, outcome?, reply?)`, `personWrites(key, text)`, `reopened(key, problem?)` (Matter read it again, or couldn't open it again), and `journal(key)`. A message the quark gives an agent goes into its running turn, or starts one that runs until the test ends it; a stop ends the running turn `cancelled`.

What a test needs that has no option of its own:

- A step of the quark's own service held mid-way (a stored write, a client's request): `provide` is applied after the quark's own layers, so a `Layer.effect` of that service can wrap the built one and wait on a `Deferred` before calling it.
- Each open in order: `agentWaits` sees every request, so it can record them and answer `undefined`.
- A journal that never answers: `agentWaits` returning `Effect.never` for `get`.
- Matter refusing to make a new agent: `refuseAgent` for an `open` whose key isn't in `agents.opened`.

| `runQuark` option | What it gives |
| --- | --- |
| `folder`, `providers` | The quark, and quarks it uses: each a folder, or `{ folder, data? }` with files for its data folder as it starts |
| `providerPermissions` | A provider's grants as it starts, by its ID: `{ terminal: { open: true } }`, all off otherwise. `permitProvider(provider, permission, on)` turns one on or off as Settings does |
| `permissions`, `answer` | Grants as they start, `{ send: true }`, all off otherwise. `answer` gets each whole confirmation and gives its decision: `"confirmed"`, `"cancelled"`, or `{ decision, inputValue?, note?, alternative? }`, where `alternative: true` with `"confirmed"` is the pick's alternative. It may give an Effect of one instead, for a person who takes their time (`PersonOptions`, `src/testing/api.ts`) |
| `data`, `secrets` | Files, as text or `Uint8Array`, and secrets before start. The secrets last across restarts and go when the test's scope ends |
| `onAgentMessage` | Answers each message an agent is told, in the agent's place. Every message is in `agents.messages` without it, once per id, with `person: true` when sent as the person's |
| `matterAgent: false \| "no-engine"` | A Matter whose agent isn't there (`AGENT_UNAVAILABLE`), or with no agent chosen yet (`AGENT_NO_ENGINE`). A tell to any agent but Matter's or one the quark opened fails `AGENT_GONE` |
| `refuseAgent` | `({ op, key, engine?, id? }) => ({ code, message })` refuses an `open`, `get` (its journal read), `tell`, `send`, `stop`, `delete` or `fork` of one agent as Matter would |
| `agentWaits` | `(request) => Effect`, what Matter waits for before it answers that request: an open, a message or a delete held mid-way |
| `engines`, `engineOptions` | The engines the person has, Matter's four otherwise, and what each offers (`Agents.options`), nothing otherwise |
| `generate` | Answers `Generate.run`; without it `Generate.run` fails `GENERATE_UNAVAILABLE` (`signed-out`), as where no agent is set up |
| `web` | Answers surface commands; `web.requests` and `web.emit` |

`startQuark` takes `permissions`, `answer`, `onAgentMessage`, `matterAgent`, `refuseAgent`, `agentWaits`, `engines`, `engineOptions` and `generate` too, and checks what a quark asks of its agents as Matter does. `runQuark` also has `searchGluons`, `watchGluon`, `cancelTask` and `tools`. A quark under test gets the test's `process.env`, its history, AWS and Git config files pointed into the test's folder. A window's test draws its component under `// @vitest-environment jsdom`.

## Sharing a quark

A shared quark is a folder in a Git repository, source only.

```mermaid
sequenceDiagram
  participant P as The person
  participant M as Matter
  participant G as The Git source
  M->>G: a branch check, one read per repository
  G-->>M: the quark's folder changed
  M->>P: an update waits, on Matter's mark
  P->>M: Update…
  M->>G: that commit, into a copy of its own
  M->>P: the review: version, permissions, diff
  P->>M: accepts
  M->>M: builds exactly the reviewed commit
```

Nothing from the repository runs before the person accepts, and what installs is what they reviewed.

### Marketplaces

A marketplace is a Git repository (`src/sdk/marketplace.ts`), in one of three forms:

| Form | What makes it | Each quark installs from |
| --- | --- | --- |
| One quark | `quark.json` at its root | The repository's root |
| Folders of quarks | Each top-level folder with a `quark.json` | Its folder |
| A list | `quarks` in its `marketplace.json`, at most 100: Git URLs and pins, freely mixed | A URL's repository root on its default branch; a pin's exact commit, at its `path` or the root |

- `marketplace.json` (`{ name, description?, version?, quarks? }`) and `icon.svg` at its root name it. `version` is 1 when given; a later one is refused whole, "This marketplace needs a newer Matter" (`MARKETPLACE_NEEDS_NEWER_MATTER`). Fields Matter doesn't know are dropped.
- A list's entry is a plain Git URL, which follows the default branch, or a pin, `{ "url", "commit", "tree", "kit"?, "path"? }`: the exact commit, Git's ID of the quark's tree there (`path`'s folder, else the root), the kit its `quark.json` names, and its folder. An object without both `commit` and `tree` is refused (`MARKETPLACE_ENTRY_REFUSED`).

  ```json
  {
    "name": "Dana's quarks",
    "quarks": [
      "https://github.com/dana/budget.git",
      {
        "url": "https://github.com/dana/tools.git",
        "commit": "0123456789abcdef0123456789abcdef01234567",
        "tree": "89abcdef0123456789abcdef0123456789abcdef",
        "kit": "2026.11.21.22",
        "path": "quarks/reports"
      }
    ]
  }
  ```

- A pin is read at exactly its commit, and its tree must be the pin's (`MARKETPLACE_PIN_MISMATCH`). No branch moves it: its quark updates when the list's pin moves, on its tile. A pin whose `kit` is newer than this Matter's shows "Needs a newer Matter" and fetches nothing (`QUARK_NEEDS_NEWER_MATTER`). A URL is resolved once, by its review, and that exact commit and tree install.
- A list shows its quarks in its order. An entry that can't be read is that entry's problem alone, with a code: named twice (`MARKETPLACE_ENTRY_TWICE`), a URL Matter refuses (`MARKETPLACE_ENTRY_REFUSED`), a repository with no `quark.json` at its root, a marketplace among them (`MARKETPLACE_ENTRY_NOT_A_QUARK`), a shape a later Matter reads (`MARKETPLACE_ENTRY_NEWER`), or the read's own failure (`GIT_*`, `SITE_*`). A list's own folders aren't read.
- A quark's page shows its icon, name, description and Install or its current state, then its pictures, its README and its declared allowed actions by name. Matter appends those actions from the same commit's manifest to the page's prose, for windows and agents alike. On the window's page, a GitHub-style README reads as prose: HTML blocks, relative-path pictures and a first-level heading matching the quark's name are left out, while inline HTML tags keep their text and web pictures stay.
- Pictures in `screenshots/` (PNG, JPEG, WebP, in name order) open in a viewer: **Actual size** shows the original pixels, **Fit** the whole picture. The README is prose for someone choosing and using the quark; development instructions belong in `AGENTS.md` and `docs/`.
- Limits (`MARKETPLACE_LIMITS`): a README of 256 KB, an icon of 32 KB, 8 screenshots of 2 MB each.
- Matter's own comes first (`OFFICIAL_MARKETPLACE`): the `quarks` repository's list, every entry pinned with its `kit`, published by that repository's CI as a signed listing on Matter's site, never read from Git. Every repository of Matter's on GitHub (`https://github.com/MatterManipulation/<name>.git`) installs only as that listing pins it (`SITE_REPOSITORY_UNKNOWN` otherwise), from its archive, once the archive's size, sha256 and files match the pin (`QUARK_ARCHIVE_MISMATCH`). A listing whose signature doesn't check is refused whole (`MARKETPLACE_UNTRUSTED`), and so is one issued before the newest this Matter accepted (`MARKETPLACE_LISTING_OLDER`); a Matter with no key set for it reads nothing (`MARKETPLACE_KEY_NOT_SET`). Another spelling of one of Matter's repositories, such as one without `.git`, is refused with the one to use (`MARKETPLACE_OFFICIAL_URL`), and so is an address Git would read as an option (`GIT_URL_REFUSED`).
- Others are read from Git's objects in a bare copy under `<home>/cache/repositories/`.
- Each is read when the person or an agent first asks for it, and again only on a refresh: nothing polls a marketplace (`src/installer/marketplaces.ts`).
- To publish, push the quark's folder with the person's own access: source only, never `node_modules/` or build output. In a list, push the quark's own repository, and add its URL to the list once, or a pin moved at each release.

### Nothing runs before the person accepts

A quark from Git is written from Git's objects, never checked out, so no hook or filter runs. Matter checks every path it writes (`src/installer/quark-files.ts`).

| Refused | Code |
| --- | --- |
| A link, a submodule, or a dependency outside the folder (`file:`, `link:`, `portal:`, `workspace:`) | `QUARK_NOT_SELF_CONTAINED` |
| A `.git` folder, a name that could leave the folder, names differing only by case | `QUARK_CONTENT_REFUSED` |
| A URL with a space, a password, token, query or fragment, or a user name outside SSH | Refused |

A repository on this computer is named by its absolute path, taken exactly as chosen, spaces and all (`gitRemoteRefusal`, `src/sdk/quark-installs.ts`).

Matter uses the person's own `git` and credentials, and never prompts for one.

### Review, then install

- Updates waiting show on Matter's mark and take one card, with a tick for each, each bound to its own commit.
- Install… or Update… fetches the commit into a copy and opens its review, which shows its source, commit, version, description and permissions. An agent's `matter_quark_install` with `url`, `ref` and `path` opens the same review, and its task names the copy's folder for the agent to read while the person decides.
- **Ask agent to review** hands Matter's agent the copy. A copy never installs as a folder (`QUARK_SOURCE_IS_REVIEW`).
- Accepting builds exactly the reviewed commit and `quark.json`, so a change to the copy installs nothing. The package records `{ kind: "git", url, ref, path, commit, tree }`.
- A folder installs without asking, unless it replaces another source or takes up data left behind. It installs the quark it held when asked, over the installation that held that ID then: a folder that holds another quark by the time it is built, or whose quark was removed while it waited, installs nothing (`QUARK_CHANGED`).
- Update checks share each repository's read and offer an update when the folder changes, with its version, its changes to allowed actions and, on GitHub or Bitbucket, a link to the diff (`src/installer/git.ts`). Tags and commits stay pinned. One written for a newer kit than this Matter's is no update to take: the quark keeps running and says "Update needs a newer Matter". A deleted folder is `QUARK_FOLDER_GONE`, and Git failures are `GIT_*`.

### Identity, replacement and removal

A quark's identity is its ID and its source: a folder, or a Git URL and folder.

| Event | What happens |
| --- | --- |
| Another source takes the ID | `QUARK_ID_TAKEN`, unless an agent's install passes `replace: true` and the person accepts, on a review naming the quark it replaces and its source. Accepting builds the copy of the folder taken for that review, over exactly that installation (`QUARK_CHANGED` if another holds it first) |
| An update or turning it off | Installation, secrets, notification answer and allowed actions stay |
| A replacement | The same, but every allowed action turns off, before the new package is recorded. The person's own version of a marketplace quark (`upstream`) keeps their decisions for the actions its package still declares under the same title, on only where its card named the action staying on; a new one starts off. The install's answer says what stayed on |
| Removal | Processes stop, writes drain, secrets and grants go; data stays unless the person deletes it |
| The next install with that ID | Asks before using the data left, as the first row of its review or of the folder install's question (`QUARK_DATA_KEPT` for an agent without `replace`) |
| Reinstall | A new installation that the old one's late answers can't reach |

A changed marketplace quark (`matter_quark_source`, then `replace: true`) records `upstream`, which only Matter sets. An update to the original is an `upstreamUpdate`: `matter_quark_upstream` gives both versions, and the agent merges them into the person's folder on their go. `matter_quark_install_folder` with `upstream` installs it, and installing the original again replaces the changed one after a review.

## Installation and trust

An installed quark is trusted code. Its backend's process contains hangs and crashes, never file or secret access. Its UI shares Matter's page, so it can do what that page can.

- **Packages are immutable.** A new hash imports a fresh UI module, and old ones stay loaded. Top levels only declare. Mounted views and Controllers own their effects and cleanup.
- **Rebuilds.** After a change to what packages run with (the package runtime: when a package's recorded `runtime` isn't Matter's own, `PACKAGE_EPOCH`, `src/installer/package-runtime.ts`), Matter rebuilds it from its recorded source before running it. A kit version alone rebuilds nothing. One that lacked a provider is built again once the provider runs.
- **A UI against another build** shows `MATTER_BUILD_MISMATCH`: restart Matter.
- **The quarks Matter comes with** install from its `quarks/` with source `matter` and update with it. One can be turned off, never removed or replaced (`QUARK_COMES_WITH_MATTER`), and an ID installed from elsewhere stays untouched. A failed install shows in Settings → Quarks and is tried again on the next start.
