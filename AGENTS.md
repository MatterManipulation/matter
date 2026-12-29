# AGENTS.md

Code, types, `effect-diagnostics.json`, Biome, and tests are the reference.

- **No agent-facing prose docs:** do not create or expand `AGENTS.md`, `.agents/skills/`, or internal `docs/` maps or checklists without checking with Alex first.

## Machines and data

- Never launch, stop, drive, change, or remove an installed Matter or `~/.matter`, and never touch an existing dev home. Always use a fresh disposable `MATTER_HOME=$(mktemp -d) pnpm dev` and clean up when done. Unset `MATTER_HOME` before running Matter's test suites.
- Before removing anything on a person's machine, state what is in it and get explicit approval.
- Stop only processes you started, by PID — never by name, pattern, or session (`pkill`, `killall`, `taskkill /IM`).
- Never print a secret, token, or full environment, and never ask for a secret in chat.
- Never expose a machine to the internet: the server binds `127.0.0.1` only, and remote access uses Tailscale Serve only (never Funnel, tunnels, or relays).
- Never drive a person's own phones. On a person's computer, work only in a folder you create and remove at the end, and warn before any command that triggers a system permission prompt.

## Git

- Commit locally; push only when explicitly asked.
- Stage exact paths; never force, rebase, or amend.

## Build, test, and kit traps

- **Packaged apps build quarks without a checkout:** runtime code belongs in `dependencies`, build-only tools in `devDependencies`.
- **Site types before typecheck:** run `pnpm exec astro sync --root site` before `pnpm typecheck` on a fresh clone.
- **Test suites:** while iterating, `pnpm test:changed` runs the fast tests importing your uncommitted change; `pnpm test` runs all fast tests (`phone/network.test.mjs` + `matter`); `pnpm test:all` and `pnpm validate` run all four projects (`matter`, `builds`, `electron`, `built`). `electron` needs Xvfb on Linux (`xvfb-run -a`) and is not green on macOS; `pnpm test` is not green on Windows. PR CI runs only `built` on macOS/Windows, so verify macOS/Windows changes on those systems.
- **Effect 4 (`4.1.2`, pinned):** check Effect's `LLMS.md` or source when unsure (`effect-diagnostics.json` and Biome enforce Effect rules). Never use `vi.useFakeTimers` around Effect code; use `TestClock` (`it.effect`).
- **Kit and built packages:** changes to public kit declarations (`@matter/sdk`, `@matter/ui`, `@matter/testing`, source `quark.json`) require updating `KIT` in `src/sdk/kit-version.ts`, `src/sdk/KIT-CHANGES.md`, and `DECLARED` in `tests/kit-version.test.ts` together. Bump `PACKAGE_EPOCH` in `src/installer/package-runtime.ts` when previously built quark packages can no longer run or lack output Matter needs.
- **Keep agent-served text current:** update `MATTER_INSTRUCTIONS`, `matter_quark_guide`, tool descriptions, and failure guidance in the same commit as behavior changes.
- **Public docs:** `docs/architecture.md`, `docs/quark-contract.md`, and `docs/glossary.md` render on the website (`site/src/lib/repo-links.ts`); `docs/building-quarks.md` ships in the kit; site rules live in `.agents/skills/matter-website/`.
