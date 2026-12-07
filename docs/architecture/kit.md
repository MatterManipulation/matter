# How a quark is built and tested

A [quark](../glossary.md#quark)'s author writes a folder. Matter's [kit](../glossary.md#kit) builds it into a [package](../glossary.md#package), which Matter installs and runs. The kit ships inside Matter, so a quark's repository needs only an installed Matter.

```mermaid
flowchart TB
    F["The author's folder"]
    K["The kit, in Matter's home"]
    B["matter-quark build"]
    O["dist/, to look at"]
    P["The installed package"]
    R["The quark's process"]
    F --> B
    K -->|"packages and compiler"| B
    B -->|"run by the author"| O
    B -->|"run by Matter's installer"| P
    P -->|"start"| R
```

Run by hand, the build writes `dist/` and installs nothing. Installing a folder or a Git commit runs the same command. The package records what it was built for, its `runtime`.

`matter-quark dev` installs the folder on each change through the running Matter's own install tool, as an outside agent would (`dev`, `src/sdk/build/cli.ts`). With `--replace` it asks that tool to replace what holds the quark's ID until an install has asked the person or installed. Matter asks before it builds, and a call that asks becomes a task: the first install that became one spends the flag, whatever the answer and whatever its build did. The CLI never answers the question.

The build and `matter-quark` commands compose Effects (`src/sdk/build/`), with one runtime at the command's entry. Native writes finish before a build folder's cleanup; npm and test commands live in owned process scopes. The `dev` watcher still debounces by 300 ms and coalesces changes during an install into one following install; SIGINT closes the watcher and drains work already admitted. The disposable declaration reader's process-group safety path is unchanged.

`@matter/testing` composes its builds, HTTP sessions and scripted agent/web requests in the test's Effect scope. The renderer's `testWindowPort().port.changed` and `.call` retain their promise contract; their Effect facades are the API boundary. Build intermediates retain native JSON bytes and parse diagnostics, and the existing strict schemas still validate source manifests, packages and wire values.

## Rules

- **A quark's repository declares none of Matter's packages or Effect.** `matter-quark link` links them from the installed kit (`linkKit`, `src/sdk/build/links.ts`).
- **A running Matter builds with the one kit it selected at startup**, `<home>/kit/<sha>/node_modules` (`prepareKit`, `src/installer/kit.ts`).
- **What Matter builds again is decided by `runtime`**, never the kit's digest or version (`packageRuntime`, `src/installer/package-runtime.ts`).
- **A package built for another runtime doesn't run.** Matter builds it again from the source it records, its folder or its exact Git commit (`builtElsewhere`, `src/server/rebuilds.ts`). If the kit failed to prepare, quarks whose packages fit this runtime run as they were. A package built for another runtime stays unavailable, with the kit's failure shown.
- **Bundled third-party notices travel with every build.** From the bundler's own record of what reached each output file (esbuild's per-output inputs with bytes in the output and what their stylesheets' `url(...)`s name; Vite's chunk modules with a rendered length, a chunk's stylesheets with what its CSS pipeline reports they `@import`, emitted files' sources, and the assets Vite inlines; and the files Matter's build copies by hand, KaTeX's stylesheet and fonts among them), `collectLicenceNotices` (`src/sdk/build/licence-notices.ts`) writes a deterministic plain-text notices file (`matter/THIRD-PARTY-NOTICES.txt` in a built quark when its bundles hold third-party code, omitted when none; `dist/THIRD-PARTY-NOTICES.txt` in Matter's own build). A bundled file's package is its nearest folder whose `package.json` has both a `name` and a `version`, wherever it sits (`node_modules`, pnpm's store, a `file:` link), and two folders saying one name and version are one entry with the licence files of both; the folder being built and `@matter/*` are no third party. A named package inside a quark's own folder (a workspace package, a vendored `file:` dependency) is listed: the build can't tell first-party from vendored code by where it sits, and a notice too many is harmless where one too few is not. Each entry names the declared licence and the one it is taken under, then carries every licence and notice file at the package's root. Permissive SPDX licences are checked against an allow list (identifiers in any case; `OR` takes its allowed branch that sits earliest in the list, `AND` requires every branch). Matter's build fails on a disallowed, unreadable or missing licence, on a package with no licence text (a notice alone is none) of its own or in `third-party-licences/`, on a pinned exact-version exception no package uses, and on a file in `dist/` that no bundle's record or copy covers; a quark's build warns on stderr and never fails. Packages a quark carries whole in `node_modules/` keep their own licence files and are not listed.

## Why it is shaped this way

- **The kit ships in Matter,** so a quark is built and tested by the host that runs it. Turned down: a kit copied into each repository. Cost: writing a quark needs Matter installed. ([decision](../decisions.md#the-installed-matters-kit-is-the-only-kit))

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| The kit fails to prepare | "Matter's tools for building quarks aren't ready" (`KIT_UNAVAILABLE`), in Settings → Quarks and on each quark built for another runtime | Quarks built for this runtime go on. Builds and tests refuse. What another runtime built stays unavailable. |
| A Matter update changed `runtime` | "Updating your quarks for this Matter" on the line beside Matter's mark, its logo | Builds each again |
| A rebuild fails: the quark was written for an older kit | "Needs an update for this Matter", or for a folder "It was made for an older Matter and needs changes" | Keeps it unavailable. A Git source offers its update if there is one, with no agent button; a folder offers Ask Matter to fix it. |
| A rebuild fails for want of a provider | Its error, naming the provider | Tries again once what Matter runs changes (`provided`) |

## Reference

<details>
<summary><b>How a quark's tests run it</b></summary>

A quark's tests run it one of two ways, with the same calls:

```mermaid
flowchart TB
    T["A quark's test"]
    subgraph RQ["runQuark: as Matter runs it"]
        RB["Builds the package"]
        RH["Matter's host, on Node"]
        RP["The quark's own process"]
    end
    subgraph SQ["startQuark: inside the test"]
        SS["Its start, in the test"]
        SM["A recording stand-in for main"]
    end
    T --> RB --> RH --> RP
    T --> SS --> SM
```

`startQuark` runs only `start`, so the test owns the clock and stands in for anything upstream.

</details>

<details>
<summary><b>More rules a change must keep</b></summary>

- **Both test runners answer one interface**, `QuarkUnderTest` (`src/testing/api.ts`).
- **What only Matter can do is tested with `runQuark`:** keyboard commands, the search box, scripted Web requests and events (no page loads), providers, gluons, enforced allowed actions (`src/testing/start-quark.ts`).

</details>

<details>
<summary><b>More of why it is shaped this way</b></summary>

- **A package is built again only when it no longer does.** `runtime` joins a hand-bumped epoch with what packages share with Matter at run time. Turned down: building every quark on every kit change. Cost: someone must remember to bump `PACKAGE_EPOCH`. ([decision](../decisions.md#a-package-is-built-again-only-when-it-no-longer-does))
- **The runtime gate doesn't depend on the kit.** Which packages may run is read from `runtime` alone, so a kit that fails to prepare can't open the gate. Turned down: letting those packages run as they were when nothing can build them. Cost: they wait until the kit is repaired. ([decision](../decisions.md#a-failed-kit-never-lets-another-runtimes-package-run))
- **Two runners, one interface,** so a test moves between them by its first line, and `until` follows a state. Turned down: tests that poll (`expect.poll`). Cost: some behaviour needs the slower runner. ([decision](../decisions.md#a-quarks-tests-run-it-two-ways-with-one-interface))

</details>

<details>
<summary><b>More ways it fails</b></summary>

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| The type check fails | `QUARK_BUILD_FAILED`, with the diagnostics | Carries them in the failure's report (`--failure`) |

</details>

<details>
<summary><b>What the kit holds, and where</b></summary>

`pnpm build` produces `artifacts/kit/`: the packages, the `matter` and `matter-quark` commands and the testing host, with a digest and a local bootstrap. Suites that test kit unpacking pack their own temporary archive via `packTestKit` (`tests/prepared-kit.ts`), so a test run leaves alone the kit a Matter running from the same checkout uses.

`@matter/sdk` carries the [quark contract](../quark-contract.md), the architecture docs and `templates/`, from which `matter-quark new` makes a repository. The commands are in the contract's [Building a quark](../quark-contract.md#building-a-quark).

| File | Holds |
| --- | --- |
| `kit.json`'s `sha256` | The kit's identity: `kitDigest` of its files' paths, kinds, run bits and bytes |
| `kit.json`'s `archive` | The archive's sha256, which checks only that it arrived whole |
| `<home>/kit/<sha>/kit.json` | The identity Matter checks the unpacked kit against |

A kit is named by what it holds: `kitDigest` (`src/installer/kit.ts`) is the same for the same code, whatever the times or order of its files.

</details>

<details>
<summary><b>Preparing the kit at startup</b></summary>

`prepareKit` (`src/installer/kit.ts`):

1. Checks platform and architecture; refuses links at `<home>/kit` or `<home>/bin`.
2. Reuses a snapshot with matching identity, ready mark, package manifests and command entry. It does not rehash that snapshot.
3. Otherwise checks the archive hash, extracts into staging, checks the extracted digest, writes its identity and ready mark, then publishes and selects it.

Matter keeps that selection until it exits. Planning, hashing, publishing, launchers and workshop changes are Effects. Calls into Node and external libraries are wrapped where called. The digest reads at most sixteen files ahead in path order and closes every file before interruption answers. Packing an archive owns its tar process in the caller's scope.

A failure crosses as `KIT_UNAVAILABLE` ("Matter's tools for building quarks aren't ready"), with the cause's words in `detail.report`.

It runs behind the window: which packages were built for another runtime is known at once, so neither the window nor the endpoint waits, and quarks whose packages fit this runtime keep running when it fails. If it fails, nothing is built again: those quarks run as they were, and a package built for another runtime stays unavailable, with the kit's failure shown (`src/server/rebuilds.ts`). Settings → Quarks shows its phase or coded failure. While quarks wait on it, the card under Matter's mark says first "Matter is getting its tools ready" (`TOOLS_WORDS`, `src/renderer/QuarksPanel.tsx`).

It is the `Kit` service's (`src/server/kit.ts`), which also reads the login shell's PATH before anything Matter runs needs it, and owns the workshop; it prepares the kit beside the start, in its own scope. Quitting ends it only where nothing is left half done: before and during the extraction, whose process group ends, during the digest's walk, and during the collection of older snapshots, which runs last; publishing the snapshot and its launchers is never cut short. The next start collects what it left and prepares again. The workshop (`makeWorkshop`) makes one change at a time, in a lane of its own, and quitting ends it between steps too. The kit's state, which Settings → Quarks and `matter_quarks` read, says preparing until the workshop is made too, ready then even when the workshop failed (its problem is said beside it), and failed with the kit's own failure. A refresh of the workshop that works clears the problem a failed one left; why the examples weren't placed stays until the next start.

`matter` and `matter-quark`'s launchers (`src/installer/launchers.ts`) run their command on Matter's runtime as Node, with any arguments or none, and scope private Node tools and `ELECTRON_RUN_AS_NODE` to the command and its descendants. Plain `matter`, with no arguments, opens Matter on that home itself (`openMatter`, `src/sdk/build/matter-cli.ts`): it starts the runtime running it with no arguments, detached, with the caller's environment less `ELECTRON_RUN_AS_NODE` and its private tools, `MATTER_HOME` set to that home, and none of the caller's input or output, and returns at once, so nothing that reads the command's output waits for Matter to quit. On macOS and Linux that is Node's spawn with `stdio: "ignore"`: Node marks every descriptor it was given close-on-exec as it starts. On Windows Node does that for its three standard handles alone, and starts every child inheriting each other inheritable handle it holds, which a shell read over pipes hands down; so there the app is started by `CreateProcessW` inheriting no handle, with no console, in a process group of its own (`src/sdk/build/windows-start.ts`, through koffi, from the kit). Like `start` and Node's spawn, it asks no breakaway from a job: a Matter opened from inside a job ends with it where that job ends what it holds. When Matter was started from a checkout, that runtime is the checkout's Electron, which opens its own default window rather than Matter; on plain Node, it reads its empty input and exits, so nothing opens (developers only). They are the only commands in `<home>/bin`, which main adds to the login shell's `PATH`.

</details>

<details>
<summary><b>Linking a quark's repository</b></summary>

`matter-quark` keeps ignored package folders whose exports reach the kit through `.kit` junctions. Linking never replaces or removes a contract it didn't link that names its owner. Derived package metadata lets npm manage peers without saving kit links. Provider contracts supplied by Matter are copied beside these packages so their own imports resolve the same kit; their installed package has no kit above it. Before commands load tests, links in nested fixture quarks are refreshed too. Ordinary dependencies keep their versions.

Tests run without Vitest's persistent module cache, which keeps absolute paths to earlier kits. The UI kit bundles neutral dependency variants, so the SDK's window entry also loads in Node tests without a DOM.

A window build resolves only imports that name Node's own modules. It keeps out of the bundle one that no package or `browser` field serves, and refuses it with the import path that pulled it in, from the bundle's metafile. A plugin that resolved every import would read the disk again for each.

</details>

<details>
<summary><b>Building a folder</b></summary>

Before staging a folder build, the installer refreshes Matter's ignored kit links there through the same `linkKit` as `matter-quark link` (`src/installer/build.ts`). A failure refuses the build with a code and guidance.

It copies the source and npm's hidden lockfile into scratch space and links ordinary dependency folders, whose imports and editor types then reach the current kit. Ordinary packages and npm-recorded local links keep their installed versions. The lockfile stays untouched.

Each build receives the contracts of installed providers whose packages have no error, off ones included, copied while their packages are held (`contractsOf`). A package waiting to be built for this runtime offers none until it is. A contract the quark carries comes before them: one its `package.json` names with a `file:` path inside its folder, links resolved, whose package names its owner (`matterQuark`), never a kit package (`carriedContracts`). A contract npm fetched, one from outside the folder and old local provider copies supply no provider.

`matter-quark link`, `check`, `test`, `build` and `dev` take the same contracts from the workshop's development snapshot (`contractsFor`, `src/sdk/build/cli.ts`), so while it is written, a consumer in a repository of its own builds and tests with its providers installed. A contract its `package.json` names comes first, as a published consumer's carried copy does in an install. A provider in neither fails the check with `PROVIDER_MISSING`, naming it.

When a source written for an older kit doesn't link to the kit, or its build exits with a failure, it fails `QUARK_NEEDS_UPDATE`. A failure that waits on a provider (`PROVIDER_MISSING`), one of Matter's own kit or home, which no change to the source mends (`KIT_UNAVAILABLE`, `KIT_HOME_MISMATCH`; `NOT_THE_SOURCE`, `src/installer/build.ts`), a timeout, a cancel or a signal keeps its own code. Its agent guidance names the kits and the kit changes since (`KIT_CHANGES`, `src/sdk/kit-version.ts`).

</details>

<details>
<summary><b>What a package's runtime records</b></summary>

`packageRuntime()` is `PACKAGE_EPOCH` (14 at this commit), then `__MATTER_RUNTIME__`, which `scripts/package-runtime.ts` computes at Matter's build:

| Part | Why it is there |
| --- | --- |
| `PACKAGE_EPOCH` | Bumped by hand when a package built before no longer runs correctly, or lacks output Matter or an agent now needs (a skill's plugin manifest, a new derived field) |
| Effect's version | Backends take it from Matter |
| React's and react-dom's versions | Their objects cross between a bundle and Matter |
| The module ABI of Electron's Node | It runs quark processes and loads their native modules |

`recordRuntime` writes it into the built `quark.json`. Built manifests carry lowercase snake_case tool names (`toolName`, `src/sdk/tool-names.ts`); the epoch's bump to 7 built again the older packages whose names held capitals.

`tests/frozen-package.test.tsx` guards `PACKAGE_EPOCH` by running a prebuilt package (`tests/fixtures/frozen-package`) as it is while its `runtime` matches. It exercises a confirming tool, live window state, skills, and an operation answering `Agents.engines` through a bundled `AgentEngine` and `fork` schema. A change that breaks that package without changing `runtime` bumps `PACKAGE_EPOCH` and rebuilds the fixture (`pnpm build`, then `pnpm frozen-package`).

</details>

<details>
<summary><b>Building again after a Matter update</b></summary>

`Rebuilds` (`src/server/rebuilds.ts`) starts beside the host, each build waiting for the kit, and checks again after each change Matter runs (`QuarkChanges.ran`). A package built for another runtime, or recording none, waits. A rebuild works offline from the files Matter keeps, several at once, the quarks in use first ([decision](../decisions.md#rebuilds-after-an-update-work-offline-in-parallel-in-use-first)): starting a quark only when opened was turned down, since 8 of 10 backend quarks run background work.

| Rule | Where |
| --- | --- |
| `BUILD_SLOTS` at once: half the cores Node counts or one per 4 GiB of memory, whichever is fewer, at least one | `src/installer/build.ts` |
| Next: once the providers its old manifest names are built (for a manifest this Matter refuses, the provider IDs the registry still reads). When they wait on each other and nothing builds, the first goes, and fails for want of its provider. | `nextToBuild` |
| Then what is in use first: a quark on screen (`QuarkStates.seen`, and the one drawing the person's background), then one with quark agents recorded | `InUse` |
| A Git quark's files come from what Matter keeps (`Repositories.installed`), its packages from npm's cache when it holds them | [Quark updates and marketplaces](quark-updates.md) |
| One that failed for want of a provider is tried again once what Matter runs, built for this runtime, differs from what it saw as its build started | `provided` |
| One the person installed again or removed meanwhile is theirs: nothing is built, nothing fails | `tookOver` (`QUARK_CHANGED`) |

A stored manifest this Matter's rules refuse keeps what the person sees and allowed, each field where its own schema reads it (`SHOWN`, `src/home/registry.ts`: title, version, description, icon, renderer, styles, window, views, settings, permissions). Its windows and menu row stay and say it can't run. Its update's review compares with the permissions it declared.

A build that fails stays unavailable, saying why in one plain line (its `error`). Agents read the build's own failure (`rebuild.failed`, `buildProblem` in `matter_quarks({ quark })`). Nothing of its old package runs.

</details>

<details>
<summary><b>What the person sees while quarks are built again</b></summary>

| Where | What |
| --- | --- |
| The line beside Matter's mark | While any quark, on or off, is being built again: "Updating your quarks for this Matter", counting none. Each quark's icon shows meanwhile, the one file such a package serves. |
| A failed quark's row, windows, and line in Matter's status | Its marketplace's update when there is one, which opens Settings → Quarks' review for those quarks |
| The mark | Leads with quarks that need an update, several as "N quarks need an update", on the menu's one line of updates. Review takes every update waiting. |
| A quark made from a folder | "X needs changes for this Matter", on a line of its own for Matter's agent, never counted with updates |
| Start again | Left out for an older kit's Git commit, whose same build fails the same way. Kept for a folder's, which may have been brought up to date (`startsAgain`, `src/renderer/quark-runtime.tsx`). |
| A quark waiting for a provider whose only need is its own update | Says it waits for that update. Only a build again promises to be tried once more (`providerMissing`, `src/installer/installer.ts`). |

The review's title and answers stay in view however short its pane, and only its body scrolls. The card hides while a dialog shows, and while the conversation that Ask Matter to fix it opened is in front. The words are `matterStatus` (`src/renderer/matter-status.tsx`).

</details>

<details>
<summary><b>Type-check failures</b></summary>

Matter's own `pnpm typecheck` runs `@effect/tsgo` with the same `effect-diagnostics.json` that a quark's check reads. Unstable API notices are off for the pinned Effect version; the errors a quark's check refuses are unchanged.

Type-check failures carry their diagnostics in a coded failure's report (`src/sdk/build/type-check.ts`). The CLI's `--failure` file passes that report to the installer apart from the process's output, so stopping the native compiler can't change it.

</details>

<details>
<summary><b>The workshop</b></summary>

The [workshop](../glossary.md#workshop) (`src/installer/workshop.ts`) copies examples, writes this kit into each one's `quark.json` (`fillKit`), and publishes immutable development snapshots holding kit links, provider contracts and provider test packages. `src/sdk/build/development.ts` owns `development.json`, which each command reads once. The kit never gains provider contracts. Only marked examples are replaced. A linked workshop stays untouched. A workshop that fails to set up shows its code and guidance in Settings and to commands, and leaves the kit's readiness alone.

</details>

<details>
<summary><b>Snapshots</b></summary>

Each time a kit or development generation is selected, an old one taken up again included, Matter marks it (`selectSnapshot`, `src/installer/snapshots.ts`). At startup, `collectSnapshots` keeps the selected generation and the one selected last before it, for a command or editor the previous Matter started. It deletes the rest, with abandoned staging folders, but for one a running command holds open on Windows, which goes at a later start. A failure is `SNAPSHOT_COLLECTION_FAILED`. A command still running on a snapshot that went fails: run it again.

</details>

<details>
<summary><b>The packaged app</b></summary>

The packaged app keeps the checkout's layout under Matter's root (`app.getAppPath()`, or a downloaded version's folder): `dist/`, runtime `node_modules/`, templates and the kit archive. Builds need no checkout or system Node. Runtime tools belong in `dependencies`. `pnpm package` checks a relocated app. The inherited `PATH` keeps the person's Node and npm. Private tools are used only by quark commands and npm install scripts.

</details>

<details>
<summary><b>@matter/testing</b></summary>

Both runners answer `QuarkUnderTest` (`src/testing/api.ts`). `runQuark` answers `HostedQuarkUnderTest`, which adds what only Matter's host has.

| Member | What it does | Runner |
| --- | --- | --- |
| `call(ref, input)` | Calls a method as its window does | both |
| `read(ref)`, `until(ref, holds)` | Reads a state, or follows it until `holds` | both |
| `follow(ref, input)` | Reads a state with an input as a window does, until the test's scope ends | both |
| `agent.call`, `agent.mcp` | Calls a tool as an agent, to completion, or answers the raw MCP result | both |
| `ownAgent(key).call`, `.mcp` | The same, as one of the quark's own agents | both |
| `restart`, `stop` | Stops the quark and starts it again on the same data; stops it | both |
| `permit(action, on)` | Turns an allowed action on or off; a call whose action is off is refused `PERMISSION_OFF` | both; the re-check as a call acts is `runQuark`'s |
| `dataDir` | Its data folder | both |
| `asked`, `notified`, `opened`, `setup` | What it asked the person, told them, opened, and said it needs | both |
| `agents` | Its scripted agents: what it did with them, and their journals the test writes | both |
| `palette` | Its index as the search box has it, and an entry run | `runQuark` |
| `permitProvider(provider, action, on)` | A provider's allowed action | `runQuark` |
| `searchGluons`, `watchGluon` | Through the host's shared gluon hub | `runQuark` |
| `web`, `tools`, `cancelTask` | Web requests, the endpoint's tool list, a task's cancel | `runQuark` |

`runQuark` builds and runs real processes in an isolated home for the test’s scope. A test file's process builds a folder once and keeps it by the folder's files, so a test that changes them gets a build of its own; the builds live in a folder the run makes and removes (`TEST_BUILDS_VARIABLE`: `matter-quark test`, or Matter's global setup, whose folder is in the checkout's `artifacts/` and holds the process entries it built for the run), and a run without one builds for each test. Use `it.effect` with its live-clock waits. `startQuark` runs `start` inside the test with a recording main stand-in and the supplied layer and contracts.

Both runners script agents through `scriptedAgents`, keep their journals, record sent/stopped/deleted agents, and retain full confirmation cards and typed answers. `startQuark` runs real commands through main’s broker and enforces its saved grants. Use `runQuark` for Web, palette and providers; Web responses and events are scripted, with no page loads.

See the table above for each runner’s supported operations.

A runner calls and answers by Matter's own rules:

- A contract version's ref carries its provider, and a hosted call goes to that quark (`servedBy`, `src/testing/hosted-calls.ts`). A quark's own service's ref is the quark's under test, or the one quark beside it that serves the name. Two that do are refused.
- `startQuark` finds a handler by its route and provider, runs it in the run's scope, and reads its end with the process's rule (`expectedFailure`, `src/quark-host/settled.ts`). A declared failure arrives as its class, a defect fails the test, a call stopped with its run answers `ABORTED`, and a stopped run answers `QUARK_NOT_RUNNING`. A call has its method's deadline as main gives it, on the test's clock: the declared `timeout` read by the build's own function (`timeoutMs`, `src/sdk/limits.ts`), on main's deadline wheel (`makeDeadlineWheel`, `src/quark-host/deadline-wheel.ts`), stopped while a card of the call waits for the person, and past it the handler is ended and the call fails `QUARK_TIMEOUT` with main's words (`callTimedOut`, `src/quark-host/process-calls.ts`).
- Its raw `agent.mcp` writes a failure as main does (`failureError`, `codedResult`).

</details>
