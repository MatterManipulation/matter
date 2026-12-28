# AGENTS.md

## This file

Cross-cutting boundaries, non-obvious failure modes, and security invariants. A quark's own rules live in its repository's `AGENTS.md`, SDK contracts in `docs/quark-contract.md`, and high-level maps in `docs/architecture.md`. **Code is the reference**—read the owning source file rather than expecting docs to narrate implementation details.

Build and review standards live in `.agents/skills/`: read `matter-build` before changing code, tests, UI, docs or guides, and `matter-review` before reviewing a change.

## Guides and docs

- Agents know Matter through what it serves them: MCP instructions (`MATTER_INSTRUCTIONS`), `matter_quark_guide`, tool descriptions, and failure guidance. Keep these current in the same commit as any behavior change.
- Update people's docs in the same commit only where the contract, mental model, or invariants changed: a quark's `description`/`guides` in `quark.json`, `docs/quark-contract.md`, the relevant `docs/architecture/` map (keep it lean—invariants, failure modes, and file pointers, not code narration), and `CHANGELOG.md` for notable changes.

## Status

Matter is in Alpha. Quarks live in their own repositories and install, test, and build against an installed Matter's kit; preinstalled quarks live in `quarks/`.

## Architecture

- Quark domain logic lives in its backend runtime; MCP, renderer, and Electron handlers are thin adapters.
- Matter and quarks are written in Effect 4 (`effect`, pinned exactly); see `.agents/skills/matter-build/effect.md`.
- Keep one source of truth or a compile-time constraint; add a drift test only when duplication is unavoidable.
- Matter (`src/`) holds no quark domain code, vocabulary, or styles; adding a quark needs no change to Matter.
- Quarks reach each other only through the provider's contract package (`@matter/<provider>`, from `public/`). A gluon is a live item one quark offers and others hold, drawn by its owner (`docs/quark-contract.md`).
- Process split: the server runs the quark host and no quark code; Electron's main holds only the shell, which forks the server (`src/shell/server-child.ts`). Each quark backend runs in its own process (`src/quark-host/quark-process.ts`), and the server routes all calls, subscriptions, and dependencies. The host needs nothing from Electron, so tests run it on Node.
- Matter first: quarks run only in Matter. Outside agents (Claude Code, Codex, MCP clients) connect to Matter's single endpoint and get the same tools, allowed actions, and confirmations as Matter's own agent. Another paired computer's agents act here only through `src/server/computer-agents.ts`.
- A quark's manifest is a flat `quark.json` (`src/sdk/build/package-manifest.ts` defines source vs built fields; built files live in `matter/`).
- Matter's home holds one kit: editor links, checks, builds, and `@matter/testing` use the installed Matter's packages and host. Matter's own tests use the starter and `tests/fixtures`, never a real quark.

## Working locally

- Targets: macOS, Linux, and Windows on arm64 and x64 (`src/platforms.ts`). Every long-lived process Matter starts leads its own process group (macOS/Linux) or Job Object (Windows) via `src/process-group.ts` and lives in an Effect scope (`ownProcess`, `src/owned-process.ts`).
- Matter ships via `pnpm package` / `pnpm release` (`docs/releasing.md`) and updates itself (`docs/architecture/updates.md`). Packaged apps run and build quarks without a checkout: runtime code belongs in `dependencies`, build-only tools in `devDependencies`. `better-sqlite3` uses N-API and needs no Electron rebuild.
- Tests: while iterating, `pnpm test:changed` runs the fast tests that import your uncommitted change, and can pass over one that only reads or builds it; before a pull request, `pnpm test` runs `phone/network.test.mjs` and vitest's `matter` project; `pnpm test:all` and `pnpm validate` run all four projects (`matter`, `builds`, `electron`, `built`). `electron` needs a display (Xvfb on Linux) and is not yet green on macOS; `pnpm test` is not yet green on Windows (`docs/not-done.md`). PR CI runs only `built` on macOS/Windows, so verify macOS/Windows changes on those systems before landing (`CONTRIBUTING.md`).
- Commit locally; push only when explicitly asked.
- Unpackaged `pnpm dev` defaults to `~/.matter-dev`. Always use a fresh disposable `MATTER_HOME` (`MATTER_HOME=$(mktemp -d) pnpm dev`) when testing, and unset `MATTER_HOME` when running Matter's test suites.
- `src/home/` owns strict formats and ordered atomic writes; unknown/older home formats are refused unchanged (no home migrations yet). Quarks own `stored` formats with versioned `migrate` (copying before migrating) and refuse unknown/newer versions. `processes.json` tracks PID + start time so crash cleanup never kills a reused PID (`docs/architecture/processes.md`).

## Machines and data

- Never launch, stop, drive, change, or remove an installed Matter or its home (`~/.matter`) from a checkout, and never touch an existing dev home someone uses. Work in a fresh `MATTER_HOME` and clean up when done. Before removing anything on a person's machine, state what is in it and get their explicit word.
- Stop only processes you started, by PID—never by name, pattern, or session (`pkill`, `killall`, `taskkill /IM`).
- Never print a secret, token, or full environment, and never ask for a secret in chat.
- Git: stage exact paths; never force, rebase, or amend.
- Never expose a machine to the internet (see Security boundaries).
- On a person's own computer, work only in a folder you create and remove at the end—never touch their checkouts, simulators, pointer, or keyboard. Tell them before any command that triggers a system permission prompt.
- Never drive a person's own phones.

## Errors and identity

- Expected failures are `CodedError` classes (`src/sdk/coded-error.ts`, created with `matterFailure`), returned over MCP via `codedResult` / `failureContent` (`src/sdk/mcp-results.ts`) and preserved across boundaries (`matterFailureOf`). Engine driver failures convert at `src/agent/agent-replies.ts`. Plain errors mean unexpected bugs.
- Identity is explicit—never infer it from string shape, name, title, path, or position.
- User-selected references and identities are used exactly as chosen: on failure, return a coded error and leave a durable visible failure state rather than falling back, rewriting paths, or dropping items. Unexpected subprocess death leaves a durable trace.
- Derive structured state from structured upstream signals; if a heuristic over free-form output is unavoidable, make it explicit, observable, and fixture-tested.

## Security boundaries

- **Only the person answers confirmations.** Confirmations, permission grants, and pairing approvals are accepted only from a connection of the person's own: Matter's window (one-use ticket over trusted Electron IPC, `src/shell/trust.ts`) or a paired device (session cookie set after explicit human confirmation, `src/door/session.ts`). MCP, quark processes, the shell's desk connection, and remote agents may ask, never answer. New page requests must be declared in `IPC` (`src/contract/channels.ts`) with schema and scope, dispatched through `src/door/dispatch.ts`.
- **No internet exposure.** The server binds `127.0.0.1` only. Remote devices reach it only over Tailscale Serve inside the person's own tailnet—never Funnel, tunnels, or relays (`src/door/tailnet.ts`, `src/contract/own-network.ts`, `src/contract/forwarded.ts`, `phone/network-cases.json`). This covers how Matter's server, phones and paired computers reach each other, not outside services a quark works with. Pairing links and tailnet knocks require explicit human approval with a matching 4-digit code (`src/door/devices.ts`); agents never receive pairing links, tokens, or screenshots while a pairing sheet is shown.
- **Loopback forwarding bounds.** Paired computers may tunnel to this computer's loopback (`GET /computer/loopback`, `src/door/loopback.ts`) or view `localhost` pages, dialing `127.0.0.1`/`::1` by number only and refusing Matter's own ports (`OwnPorts`, `EnginePorts`) so nothing reaches Matter itself or hops to a third computer. Quark-offered loopback listeners (`src/server/loopback-ports.ts`) are unauthenticated on local loopback—the quark server must authenticate its own connections.
- **Server-owned permissions & confirm-then-act.** `permissions.json` is server-owned; quarks only read grants (`Quark.allowed`). Handlers never run while an action is off. Undecided actions on direct agent calls meet Matter's own card first (`src/quark-host/router.ts`), bound to `{ id, installation, revision }`, tool, frozen input, and agent life/mode—refusing on any drift. All confirm-then-act and removal flows carry the exact reviewed target and refuse on drift rather than re-resolving. Allowed actions start off except Matter's "Let agents see Matter's windows" and "Change Matter's look".
- **Paired computers are one trusted group, with narrowed agent routes.** A paired device acts as the person (except desktop-only acts like native choosers). Remote agents work here only via `POST /computer/tool` and `POST /computer/helpers` (`src/server/computer-agents.ts`), subject to this computer's grants/cards, limited to one hop (`COMPUTER_ONE_HOP`), and answering only their own helpers' questions (`matter_subagent_answer`). Remote updates (`POST /computer/update`, `src/server/remote-update.ts`) only restart into a release this computer already downloaded and verified with its own loader key; a paired page's `matter.updates.restart` does the same and takes only the version shown. Skills sync (`POST /computer/sync/skills/manifest`, `GET`/`POST /computer/sync/skills/item`, `src/server/skills-sync.ts`) accepts only paired computers (`device.computer`), bounds wire and uncompressed bodies, refuses links and non-portable paths, and writes only inside `~/.agents/skills` and `~/.agents/.matter-skills-sync`.
- **Local secrets and quark windows.** Secrets, `<home>/mcp-token`, `<home>/devices.json`, and `<home>/computers.json` are stored `0600` inside `0700` dirs (unencrypted, readable by anything running as the person). Quark window code runs inside Matter's page and shares its privileges across connected computers—installed quarks are trusted code.
- **Dev stdin gate.** Only the `--matter-dev` flag passed by `pnpm dev` accepts dev commands on stdin; nothing a quark or renderer controls may.

## Upstream load

- Never storm upstream APIs. Watches use blocking/long-poll reads, observe only declared resources, stop when idle, and fan out from one shared snapshot.
- Polling is declared via `Poller.every` (minimum gap, jittered exponential backoff on failure, single-flight, paused while nothing of the quark is on screen unless marked `unseen` with slower idle cadence). No ad-hoc poll loops or per-consumer fan-out.
