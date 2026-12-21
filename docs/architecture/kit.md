# How a quark is built and tested

A [quark](../glossary.md#quark)'s author writes a folder. Matter ships its [kit](../glossary.md#kit) inside the app and builds the folder into an installed [package](../glossary.md#package), so a quark's repository needs only an installed Matter. `matter-quark build` writes `dist/` for inspection; installing a folder or Git commit runs the same build, and `matter-quark dev` installs on change through the running Matter.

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

A quark's tests run either inside the test process or as a real hosted process, behind one `QuarkUnderTest` interface:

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

## Rules

- **A quark's repository declares none of Matter's packages or Effect.** `matter-quark link` links them from the installed kit via ignored `.kit` junctions, leaving ordinary dependencies and lockfiles untouched.
- **One kit per run, prepared behind the window.** Startup selects one `<home>/kit/<sha>/` snapshot (identified by deterministic content digest, never mtime) and keeps it until exit; `collectSnapshots` retains only the active generation and the one before it. Neither the window nor compatible quarks wait for kit preparation; builds and tests wait on it.
- **Rebuild eligibility is decided by `runtime` alone.** `packageRuntime()` joins a hand-bumped `PACKAGE_EPOCH` with the runtime boundary shared with Matter (Effect, React/react-dom, Electron's Node module ABI) and stamps it into `quark.json`. Packages built for another runtime never run—even if kit preparation fails—and are rebuilt offline from their recorded folder or exact Git commit, providers before consumers and in-use quarks first.
- **The workshop separates development snapshots from the kit.** The kit never gains provider contracts. The [workshop](../glossary.md#workshop) publishes immutable development snapshots (`development.json`) holding kit links and installed providers' contracts for `matter-quark` commands; a quark's own `file:` contract takes precedence.
- **Bundled third-party notices travel with every build.** `collectLicenceNotices` inspects bundler outputs (esbuild, Vite) and copied assets to emit deterministic `THIRD-PARTY-NOTICES.txt`. Matter's build fails on disallowed/missing licences or uncovered output files; quark builds warn on stderr.
- **Two test runners, one interface.** `startQuark` runs `start` in-process with a recording stand-in and test clock; `runQuark` runs real processes in an isolated home for host-only behavior (palette, providers, gluons, scripted web, enforced permissions). Both enforce Matter's method timeouts and failure rules.
- **Launchers isolate Matter's runtime.** `<home>/bin/matter` and `matter-quark` run on Matter's binary with `ELECTRON_RUN_AS_NODE` scoped to the command; plain `matter` detaches without inheriting caller pipes or Windows handles so shells return immediately.

## How it fails

- **Kit preparation fails (`KIT_UNAVAILABLE`):** Compatible quarks keep running; builds and tests refuse; incompatible quarks stay unavailable with the kit's error.
- **Matter update changes `runtime`:** Matter rebuilds quarks offline in parallel (`BUILD_SLOTS`) while showing their icons; failed rebuilds stay unavailable and never run the old package.
- **Quark targets an older kit (`QUARK_NEEDS_UPDATE`):** Git sources offer marketplace updates (no Ask Matter); folders offer Ask Matter to fix it.
- **Missing provider (`PROVIDER_MISSING`):** Retried automatically once the set of running quarks built for this runtime changes.
- **Type-check fails (`QUARK_BUILD_FAILED`):** Diagnostics pass to the installer via `--failure`, separate from process stdout/stderr.

## Where it lives

- **Kit unpacking, digest, snapshot GC, launchers:** `src/installer/kit.ts`, `src/installer/snapshots.ts`, `src/installer/launchers.ts`, `src/server/kit.ts`
- **Workshop and development snapshots:** `src/installer/workshop.ts`, `src/sdk/build/development.ts`
- **`runtime` and frozen-package guard:** `src/installer/package-runtime.ts`, `scripts/package-runtime.ts`, `tests/frozen-package.test.tsx`
- **Builds, contracts, background rebuilds:** `src/installer/build.ts`, `src/server/rebuilds.ts`
- **`matter-quark` CLI, linking, type-check, notices:** `src/sdk/build/cli.ts`, `src/sdk/build/links.ts`, `src/sdk/build/type-check.ts`, `src/sdk/build/licence-notices.ts`
- **`@matter/testing` runners:** `src/testing/api.ts`, `src/testing/start-quark.ts`, `src/testing/hosted-calls.ts`

See [the quark contract](../quark-contract.md#building-a-quark) for commands and [Quark updates and marketplaces](quark-updates.md) for cached Git sources.
