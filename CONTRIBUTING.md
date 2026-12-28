# Contributing

Matter is in Alpha. Its features, the quark kit and its tools may still change, and a quark written today may need changes later. From the first release on, every change a quark must make for a new kit is recorded in [`src/sdk/KIT-CHANGES.md`](src/sdk/KIT-CHANGES.md).

## What is welcome

- Bug fixes.
- Documentation.
- Quarks of your own. A quark lives in its own repository and needs no change to Matter: start with [Building a quark](docs/quark-contract.md#building-a-quark).

Open an issue before you build a feature in Matter itself. A feature belongs in Matter only when it needs the host: processes, permissions, confirmations, caller identity. Most features fit better as a quark, and the issue is where that gets settled.

Matter is a small project. A pull request may wait a long time for a review, and a good one may still not be merged. There is no promise of either.

Bugs in Matter or in any official quark go to [`MatterManipulation/matter`](https://github.com/MatterManipulation/matter/issues). Vulnerabilities never go in a public issue: see [SECURITY.md](SECURITY.md).

## What a pull request shows

- What changed, and why.
- What you ran and what you saw: the commands, at least those [before a pull request](#before-a-pull-request), and the part of their output that matters. "Tests pass" on its own is not evidence.
- Before and after pictures for anything a person sees, and a short recording when it moves.
- Whether an AI model wrote any of it. If one did, name the model and the tool, and the human accountable for the change, who has read all of it and answers for it.

The [pull request template](.github/PULL_REQUEST_TEMPLATE.md) asks for each of these.

## Before a pull request

Run these four, in this order, in a shell where `MATTER_HOME` is not set:

```sh
pnpm exec astro sync --root site
pnpm typecheck
pnpm test
pnpm check
```

`astro sync` writes the site's generated types, which `typecheck` reads. If a test times out on a busy machine, run that file alone: `pnpm vitest run <file>`.

On Windows, run the list CI runs there ([on Windows](#on-windows)) and `pnpm check` instead: `pnpm test` isn't checked on Windows yet, takes about half an hour there, and two of its files time out ([what fails](docs/not-done.md#unverified-on-macos-and-windows)).

## Working on Matter safely

You need Node 24.21 or later (`.node-version` pins the exact version CI uses) and pnpm 12.18.0, as `engines` and `packageManager` in `package.json` name them. [README.md](README.md#platforms) lists the systems Matter runs on. [`.gitattributes`](.gitattributes) keeps text files LF on every system (including Windows with Git's default settings) and leaves binary assets and content-addressed test blobs untouched.

A development run uses the quarks and data in the home it is given. Give it a new, empty one every time, so it leaves your own Matter alone:

```sh
pnpm install
MATTER_HOME=$(mktemp -d) pnpm dev
```

In PowerShell:

```powershell
$env:MATTER_HOME = (New-Item -ItemType Directory (Join-Path $env:TEMP (New-Guid))).FullName; pnpm dev
```

Arguments after `pnpm dev` go to Electron, such as a DevTools port: `pnpm dev --remote-debugging-port=9334`. On Linux with no display, run it under Xvfb: `MATTER_HOME=$(mktemp -d) xvfb-run -a pnpm dev`.

The run is ready when Matter's window has opened and `<home>/bin/matter-quark` exists. Wait for both before a second terminal uses that home. To stop it, press Ctrl-C in the terminal running `pnpm dev`. A script sends `SIGINT` to that run's `node scripts/dev.mjs` process instead. Wait for that process to exit before you remove the home. On Windows, a script ends that process instead (`Stop-Process -Id <its ID>`), and Matter quits as its input closes. Ctrl-C there ends Matter at once, as a crash would, and its next start forgets what it had recorded running (answer `Y` if the terminal asks to terminate a batch job).

Use the same `MATTER_HOME` (or that home's `bin/matter-quark` with `MATTER_HOME` unset) when you work on a quark against that run: `export PATH="<home>/bin:$PATH"`, or in PowerShell `$env:Path = "<home>\bin;$env:Path"`, puts it on the path for that session. Run Matter's test suites in a shell where `MATTER_HOME` is **not** set (`unset MATTER_HOME` on macOS/Linux; `Remove-Item Env:MATTER_HOME` in PowerShell), or tests fail with `KIT_HOME_MISMATCH`.

| Command | What it does |
| --- | --- |
| `pnpm dev` | Builds Matter, starts it, and rebuilds what each edit touches |
| `pnpm test` | The fast tests |
| `pnpm test:changed` | While you work: the tests of `pnpm test` that import a file you changed and haven't committed (`pnpm test:changed origin/main` counts the branch's commits too), or all of vitest's when it is one many tests run without importing, such as the SDK, the agent or the quark host (`NOT_IMPORTED` in `vitest.config.ts`). It can still pass over a test that reads or builds a changed file, and skips `phone/network.test.mjs`, so run `pnpm test` before a pull request |
| `pnpm test:all` | Every test, including real quark builds and Electron windows. Run `pnpm build` first on a fresh checkout; opens real windows on macOS and Windows, and needs a display on Linux (`xvfb-run -a pnpm test:all`, otherwise window tests skip). Not green on a Mac yet: [on macOS](#on-macos) |
| `pnpm vitest run <file>` | One test file, such as one that timed out in a full run |
| `pnpm typecheck` | TypeScript. It keeps what it checked in `node_modules/.cache/` and checks again only what a change reaches: about a second after most edits, longest after a change to a type much of Matter imports |
| `pnpm check` | Formatting and lint (Biome) |
| `pnpm knip` | Unused files, exports and dependencies |
| `pnpm validate` | `typecheck`, `test:all`, `check`, `knip`, the dependency audit and a build (run `pnpm build` first on a fresh checkout so `test:all`'s built-app tests pass). Not green on a Mac yet: [on macOS](#on-macos) |

The phone apps' own test suites live in [Android build and test](phone/android/README.md#build-and-test) (no Mac needed) and [iOS build and test](phone/ios/README.md#build-and-test) (Mac with Xcode).

## Continuous integration

Every pull request and push to `main` runs `.github/workflows/ci.yml` on GitHub-hosted runners with read-only permissions and no secrets, using the Node version in [`.node-version`](.node-version). A first-time contributor's pull request from a fork waits for a maintainer to approve the workflow run before it starts. A pull request runs every job below but the full `macOS` and `Windows` ones, and instead a short check on each, `macOS (short)` and `Windows (short)`: `pnpm install --frozen-lockfile`, `pnpm build` and `pnpm vitest run --project built`, so Matter's window really starts there. The full `macOS` and `Windows` checks run on a push to `main`, when CI is run by hand (Actions → CI → Run workflow) and in a release, which needs them passed on its commit ([docs/releasing.md](docs/releasing.md)). A change to code for macOS or Windows runs that system's checks below before its pull request.

| Job / Runner | What it runs |
| --- | --- |
| `Linux` (`ubuntu-24.04`) | `pnpm install --frozen-lockfile`, `pnpm exec astro sync --root site`, `pnpm typecheck`, `pnpm check`, `pnpm knip`, `pnpm audit --audit-level high`, `pnpm build`, `pnpm site:pages`, and `xvfb-run -a pnpm vitest run --project built` |
| `Linux (...)` (`ubuntu-24.04`) | `matter` in 3 shards (shard 1/3 also runs `node --test phone/network.test.mjs`), `builds` in 2 shards, and `electron` under `xvfb-run -a`. Only `matter` and `builds` are sharded; only `electron` and `built` use Xvfb |
| `macOS` (`macos-15`), not on a pull request | `pnpm install --frozen-lockfile`, `pnpm exec astro sync --root site`, `pnpm typecheck`, `pnpm build`, `pnpm test`, and `pnpm vitest run --project built` (the built-app test files) |
| `Windows` (`windows-2025`), not on a pull request | `pnpm install --frozen-lockfile`, `pnpm exec astro sync --root site`, `pnpm typecheck`, `pnpm build`, `node --test phone/network.test.mjs`, and `pnpm vitest run --project built` (four of the six built-app cases skip on Windows, leaving the app-start check and the shipped licence notices) |
| `macOS (short)`, `Windows (short)` (`macos-15`, `windows-2025`), on a pull request only | `pnpm install --frozen-lockfile`, `pnpm build` and `pnpm vitest run --project built` |
| `Quarks 1/3` to `Quarks 3/3` (`ubuntu-24.04`, CI-only) | Each clones the official marketplace and its quarks anonymously and runs its group's quarks' `npm ci`, `npm run validate` and `matter-quark build` against this commit's kit (`scripts/ci/quarks.ts --group <n>/3`; the groups are in `scripts/ci/quark-groups.ts`, Code with Browser and Terminal, whose contracts it uses). Every clone error fails the job, and so does a quark the marketplace lists at `main` that the groups don't hold exactly once |
| `Whole check` (`ubuntu-24.04`) | Final gate: succeeds only when every check job succeeded |

To run the same checks CI runs on your system (with `MATTER_HOME` unset; the official `Quarks` check is CI-only, though `node scripts/ci/clone-quarks.ts <folder>` and then `node scripts/ci/quarks.ts <folder> [<quark>...]` after `pnpm build` check them all, or the ones named, the same way):

### On Linux (Ubuntu 24.04)


```sh
# Install Xvfb and Electron's system libraries once.
bash scripts/linux-deps.sh

pnpm install --frozen-lockfile
pnpm exec astro sync --root site
pnpm typecheck
pnpm check
pnpm knip
pnpm audit --audit-level high
pnpm build
pnpm site:pages
pnpm test
pnpm vitest run --project builds
xvfb-run -a pnpm vitest run --project electron --project built
```

### On macOS

On a Mac, the checks are these, the ones CI runs there, and not `pnpm test:all` or `pnpm validate`. The real-window tests (the `electron` project) are checked on Linux under Xvfb. On macOS their windows open on your screen, and many of their layout tests don't pass yet ([what fails](docs/not-done.md#unverified-on-macos-and-windows)).

```sh
pnpm install --frozen-lockfile
pnpm exec astro sync --root site
pnpm typecheck
pnpm build
pnpm test
pnpm vitest run --project built
```

### On Windows

On Windows, the checks are these, the ones CI runs there, and not `pnpm test`, which isn't green there yet ([what fails](docs/not-done.md#unverified-on-macos-and-windows)).

```powershell
pnpm install --frozen-lockfile
pnpm exec astro sync --root site
pnpm typecheck
pnpm build
node --test phone/network.test.mjs
pnpm vitest run --project built
```

### A quark's pull requests

A quark lives in a repository of its own, and each carries `.github/workflows/check.yml` (`matter-quark new` lays it into a new quark from `templates/quark-repository/`). On every pull request it calls Matter's reusable `.github/workflows/quark.yml` at `main`: on a GitHub-hosted `ubuntu-24.04` runner, with read-only permissions and no secrets, it checks out the quark and Matter's `main`, builds Matter's kit (`pnpm install --frozen-lockfile`, `pnpm build`) into a home of its own where no Matter starts and no provider is installed, then with the kit's npm runs the quark's `npm ci`, `matter-quark link`, `matter-quark check`, `matter-quark test` under Xvfb, `biome check .` and `matter-quark build`. A published quark carries the contracts it uses ([Dependencies](docs/quark-contract.md#dependencies)), so the workflow takes no inputs. Every run step is `scripts/ci/quark.sh`, which runs the same way on Ubuntu 24.04 with `scripts/linux-deps.sh`'s packages and this checkout's Node and pnpm:

```sh
bash scripts/ci/quark.sh <quark folder>
```

`tests/quark-workflow.test.ts` checks that the caller every new quark carries names this workflow and passes no input it lacks: those copies live in other people's repositories, so a rename or a new required input would break their checks.

## Licence

What you contribute is under the [MIT licence](LICENSE), and what you contribute to `templates/` under the [MIT No Attribution licence](templates/LICENSE).

## Where the standards live

| File | What it holds |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | The boundaries and invariants every change keeps, the security boundaries among them |
| [`.agents/skills/matter-build`](.agents/skills/matter-build/SKILL.md) | How Matter is built: design, correctness, tests, interface and writing |
| [`.agents/skills/matter-review`](.agents/skills/matter-review/SKILL.md) | How a change is reviewed before it lands |
| [`docs/architecture.md`](docs/architecture.md) | How Matter works, part by part |

The entries in `.claude/skills/` are symbolic links to `.agents/skills/`. A Windows checkout without symbolic links makes them plain files that hold only the path: the skills themselves are in `.agents/skills/`.
