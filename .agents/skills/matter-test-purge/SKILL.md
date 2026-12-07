---
name: matter-test-purge
description: How to purge low-signal, slow, and redundant tests in Matter (or a quark) safely and token-efficiently: baseline timings, static inventory, parallel shard audits, over-cut review, disjoint execution, knip cleanup, and verification. Use when asked to purge, snap, slim, or speed up a bloated test suite.
---

# Purging low-signal tests

Follow `AGENTS.md` and `.agents/skills/matter-build/SKILL.md` (Tests). Keep scratch artifacts (inventories, shard manifests, verdicts, JSON timings) outside the repo.

## Keep bar vs. cut rubric

**Protect (do not delete sole guards):**
- `AGENTS.md` security boundaries: human-only confirmation resolution, door ticket/cookie/knock auth, Tailscale/own-network and no-Funnel checks, loopback own-ports/offers, permission grants and live revocation, one-hop computer-agents, remote-update version pinning, secrets and pairing.
- Deterministic-clock auth/expiry guards (never cut these as "timing").
- Process-group/Job-Object reaping, home/stored atomic writes and format refusal, update signature/fallback, outbox never-lost/never-duplicate, delta engine, `journalWindow`/`HeardTo` ordering, join suites (`main-runtime`, `main-joins`, `*-join`).
- Documented budget/perf guards (`renderer-preloads`, `shell-render-cost`, `conversation-render-cost`, `mcp-budget`, `kit-version`, `frozen-package`) and sole guards of public `@matter/sdk`, `@matter/testing`, or `@matter/ui` APIs.

**Cut, trim, or merge:**
- One-off narrow fix files and fragmented 1–3 test files (delete if redundant, or fold the 1 useful case into an owning sibling to cut Vitest module-load and per-file `hosted-home` rebuild overhead).
- Brittle `jsdom` tests asserting English copy, CSSOM/stylesheet rules read off disk, `classList`/markup, or micro-render trivia.
- Electron boots locking hardcoded pixels, subpixel tab jitter, or rAF animations (fold surviving interaction tests into shared Electron boots).
- Heavy work hiding in the fast `matter` project: accidental `kit build` calls, real engine binary spawns, real `setTimeout`/backoff loops already proved on `TestClock`, or large cartesian/pixel-rendering loops.
- Same invariant repeated across unit, full-`<MatterApp>` jsdom, and subprocess layers; type/schema-guaranteed checks; mock-call mirrors; source-scanning tests that are not unavoidable drift checks; redundant `.each` rows.

## Procedure

### 1. Baseline and static inventory (zero LLM tokens)
- Run the fast suite once under `/usr/bin/time -p` with `--reporter=json --outputFile=<scratch>/baseline.json` so every file has exact duration and case count.
- Run one Python script to scan `tests/` and `quarks/*/test/` (excluding `tests/fixtures/`) for `{file, lines, tests, dur_ms, jsdom, source_scan, real_timers, referenced_by}` (grepping `docs/`, `AGENTS.md`, `vitest.config.ts`, `scripts/` for test filenames).
- Partition all test files into **6–9 disjoint domain shards** (keep `builds` + `electron` in their own shard) and write `<scratch>/shard-<N>.json`.

### 2. Parallel read-only shard audits (token-efficient)
- Launch one subagent per shard (`isolation: "shared"`, read-only on repo, writing only `<scratch>/verdict-<N>.json`).
- **Keep token cost low:** instruct each worker to batch-inspect small/similar files with short scripts and read only large, slow, or nuanced files in full; return compact JSON only (`file`, `action`: `DELETE_FILE | TRIM_FILE | MERGE_INTO | KEEP`, `target`, `category`, short `reason`, `covered_by`, `trim_details`, `est_lines_removed`, `updates_needed`).
- Verify programmatically that 100% of inventory files appear in verdicts and zero `MERGE_INTO` targets are themselves deleted or merged.

### 3. Dedicated over-cut review pass
- Extract all `DELETE_FILE` verdicts into `<scratch>/delete-review.json` and run **one** focused reviewer over that list (with the full verdict map to check broken `covered_by` twins).
- Restore only real sole guards from the **Protect** list above (typically 5–15 files). Do not undo legitimate cuts of UI polish, copy, CSS, or duplicates.

### 4. Disjoint execution
- Delete approved `DELETE_FILE` files in one script.
- Reassign any cross-shard `MERGE_INTO` to the target file's shard and assert **0 file collisions** across workers.
- Launch parallel edit workers (each touching only its assigned test files—never `src/`, `docs/`, or `vitest.config.ts`).
- Rules for edit workers:
  - Preserve file-header directives (`// @vitest-environment jsdom`) and remove unused imports/helpers left behind.
  - Never add `test.concurrent` around tests using global cleanup hooks (`onTestFinished` / shared `cleanups`).
  - Hoist repeated per-test `buildQuarkPackage` / `packTestKit` unpacks into `beforeAll` where safe; never split tests into new standalone files.
  - Run `pnpm biome check` and `pnpm vitest run` on their modified files before reporting back.

### 5. Central cleanup (lead only)
- Update `vitest.config.ts` (`BUILDS`) and live `docs/architecture/*.md` references to deleted/merged tests.
- Refresh any obsolete snapshots (`pnpm vitest run <file> --update`).
- Run `pnpm knip`: delete unused test helper files/fixtures and un-export strictly internal test-only declarations. **Never un-export anything under `src/sdk/`**—it changes the public kit declaration hash and fails `tests/kit-version.test.ts` (keep a 0 ms test or reuse the export in an existing test instead).
- Run `pnpm exec astro sync --root site && pnpm typecheck && pnpm check && pnpm knip`.

### 6. Verify, review, and report
- Re-run the exact baseline fast-suite command (`/usr/bin/time -p`, JSON reporter) and build a before/after table (files, cases, summed file time, wall-clock, CPU, net lines).
- Run `pnpm build` and the slower suites (`builds`, `electron`, `built`, under `xvfb-run` on headless Linux), verifying `tests/kit-version.test.ts` passes.
- Run one second-reader review with an anti-scope-creep brief (P1/P2 sole-guard gaps, broken edits, and non-test diff safety only; exclude UI polish and exotic edges), fix verified P1/P2 findings in place without creating new files, and re-run affected suites plus `knip`, Biome, and `typecheck`.
