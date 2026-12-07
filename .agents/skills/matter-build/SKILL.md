---
name: matter-build
description: Matter's standards for building Matter and the quarks it ships, beyond AGENTS.md: the product lens, design, correctness, tests, UI, agent-facing text and writing. Use before changing code, documentation or guides in this repository, and when judging whether a change is good enough to land.
---

# Building Matter

`AGENTS.md` holds the repository's boundaries and invariants; this skill holds the standards beyond them. Read what the change touches: [effect.md](effect.md) for Effect code, [ui.md](ui.md) for anything a person sees, [agent-text.md](agent-text.md) for anything an agent reads, [writing.md](writing.md) for prose. `docs/building-quarks.md` is this skill and `matter-review` distilled for a quark's own repository, shipped in the kit: a rule changed here that applies to quarks changes there in the same commit.

## The lens

Matter is everyone's workspace: a person who does not code makes it theirs by asking an agent for quarks. Decide from that person.

- **A frame.** Matter is a frame you build on: sturdy, fast, out of the way and built to last. Quarks go on it, so the frame holds them, runs them and makes them easy to build.
- **Host test.** A change belongs in Matter only when it needs the host: process ownership, deadlines, caller identity, permissions, confirmations, streams to a window. Code that only saves quarks work belongs in the quark, or in a shared package outside Matter. `@matter/ui` holds primitives and conversation parts, never standalone widgets or content renderers.
- **Agents and people do the same things**, with approval for some. Within `AGENTS.md`'s security boundaries, a quark, its agent and an outside agent can do what Matter and its agent can, and what Matter gains, quarks gain through the same parts and SDK. Every act on work ships with its tool in the same change; view-only controls (read or unread, folds) get none.
- **A limit names what it protects.** No act is refused for who asks: the person decides on a card showing caller, operation and what changes. A limit on who may act, or on input, size, delay or results, stays only where it protects the person, a security boundary or an upstream, and says which. Otherwise remove it, or raise it when `AGENTS.md` holds it.
- **The person decides.** Everything Matter is made of gets a label and stays in view. When anything the person chose or owns fails (a quark, source, key or file), tell them plainly so they act. Matter retries the same thing at most; it never swaps in another target or default, rewrites their data or decides for them. Nothing restarts, updates or acts on a computer unasked: one press after seeing what it will do. Never hand the person a technical choice (file format, protocol, library).
- **Visual taste is the maintainer's call.** The intro and backdrops stay apart from the core: shell code reads theme roles and settings, never the active backdrop, and both stay out of size or complexity judgments.

## Design

Lean, predictable, maintainable and testable, with bad states unrepresentable.

- **Less machinery.** Simpler machinery, flows and concepts win, and the best change may write no code. Ask first whether a plain rule, a stated limit, the person doing it once or dropping the feature does the job. Before a cache, marker file, second record, background reconciliation or retry layer, state what the person loses with the plain rule ("a restart interrupts; work resumes when opened"), and build it only for a real loss. Rare cases get a plain failure.
- **Nothing for later, nothing for before.** Build what a caller uses today; a registry, factory, wrapper or flag waits for its second user. No backwards-compatibility machinery (`AGENTS.md`, Working locally). When a feature goes, its exports, branches, fallbacks, comments and allowlist entries go with it. Ported code takes the better shape on the way in.
- **Don't reinvent the wheel.** Where T3 Code solved it (threads, helpers, engines, server and devices), read its latest source before designing and adapt what is smoother or leaner, never copying blindly.
- **In scope.** Build only what was asked. Name and park any issue met in another layer; never patch it in passing.
- **One owner** for every fact, limit, list, mapping and decision; one job has one way and one name. A module sits where its meaning is, and moved code takes its invariant comments along.
- **Unrepresentable.** Prefer structure where wrong states cannot be expressed over tests that catch them: tagged unions over optional pairs, required members where the host always provides them, input parsed at the boundary and failing closed, order enforced by types or acquisition.
- **Cascades mean redesign.** When a change drags other layers in, or reviews keep finding bugs in one seam, the design is the bug, and nothing is frozen in development. One rule that makes the race unrepresentable beats a fourth guard. Keep what was decided and compute what follows from it, rather than storing both.
- **Explainable.** If a feature takes more than a line or two to explain, simplify or drop it. Explain it for people in the documentation before writing code.
- **Verifiable.** A test or measurement proves code works on every platform it claims; a run on someone's screen or "should work the same way" does not. Keep what is hard to verify only with a stated reason, or redesign it.
- **Sturdy or not at all.** Drop a feature that can break legitimate use (platform quirks, tool output formats, user settings); state the limit instead. Prefer fail-safe designs, such as an extra rebuild or a visible prompt.
- **Per engine, by its signal.** An agent feature works on every engine with a structured signal for it, and where an engine lacks one it states that engine's limit in its own words; it never waits for all engines and never becomes a rule for the others. Add nothing for an engine quirk Matter does not use.
- **Proportionate security.** Size a risk first (who reaches it, what it reaches, how anything leaves), fix the cheap concrete part at once, and add platform machinery only when warranted. Matter's users are non-technical and understand little of what happens under the hood, so it must be secure for them.
- **Comments and lint.** Comments record non-obvious invariants and consequences, not narration or history; prefer a type or test when enforceable. Restructure code to satisfy lint; a suppression is one targeted line saying why the rule does not apply, never file-wide.

## Correctness

Most frequent review defects first:

- **Stale.** Capture identity, generation or revision before `await` and check it after, before writing or showing. Set busy guards before the first `await`, and serialize one-at-a-time work through one lane. Late or out-of-order events never overwrite newer state or revive finished work.
- **Settle.** Every start, stop, cancel, quit and failure path ends what it began, releases what it holds and clears busy state. Cancellation travels through every hop, nothing registers after stop, and caches, registrations and temp copies go with their owner.
- **Shown is true.** Draw or publish nothing before it opens, keep busy and stale visible until fresh data arrives, and show each failure once with a working recovery.
- **Failures stay failures.** Only a missing file may mean empty; any other read error is a coded, visible failure. Caught errors leave visible failure state with no spinner turning and no step marked done. Never treat them as success or absence, block unrelated work or clear another owner's failure. Aborted or timed-out work has an unknown outcome, not "nothing ran".
- **Exact record.** Bind requests, answers and writes to the record and revision the person saw through every hop (`AGENTS.md`, confirm-then-act). Enforce each rule once, in the single dispatch path.
- **Hooks.** Logic an effect runs that needs fresh values without re-running goes in React's `useEffectEvent`, never a ref copied on each render.
- **Every platform.** Paths, commands and user-facing words hold on macOS, Linux and Windows alike.
- **Built packages.** Bump `PACKAGE_EPOCH` in `src/installer/package-runtime.ts` when an old built package no longer runs correctly on this Matter or lacks output Matter or an agent now needs, so every installed quark is built again after the update. Leave the epoch alone when old packages work fine.
- **Data that grows** with use lives in SQLite, the quark's own pinned dependency: transactions, constraints and queries instead of rewritten files and stored copies.

## Tests

- **Proof is not a permanent test.** Prove every fix (a temporary test, a repro command, or before/after captures), report the result, and delete the temporary test before committing unless it clears the keep bar. Zero new tests is normal for a narrow fix.
- **Keep bar.** Commit a permanent test only when both hold: it catches a realistic regression that TypeScript, schemas, Biome, and existing tests miss, and either normal users would hit it badly enough to hotfix or it guards a high-consequence area (security/permissions/secrets, data loss/home formats, process safety, stuck/lost runs, protocol/SDK contracts, or a documented budget/render-cost guard). Extend an existing file or table instead of creating a standalone file for one fix; leave out UI polish, copy, layout/threshold/scroll/focus tweaks, and exotic edges.
- No end-to-end tests: each test exercises one layer and fails for one reason, with no full-app flow and no browser driving windows. Join tests are the exception.
- Verify externally observable behaviour (responses, return values, codes, persisted state, requests, rendered output), never mock calls. Text the test supplied itself is a value; message prose stays free to change.
- No test that restates the implementation or cannot fail: break the code once to see a new test fail, and make fixtures differ wherever the test tells them apart. Delete shallow tests that prove nothing.
- A live engine proves plumbing once; deterministic tests prove behaviour.
- Test pure logic without a UI. UI tests query by role, label and visible text, never markup or class names.
- Proving a control takes a pointer press needs hit-testing at its point or a real input event; `element.click()` reaches through overlays and proves neither.
- Fake time, never wait on it, and keep the harness like production. Unit-test pure parsers and rules around processes, sockets and files, not the IO itself.
- Keep conventions in comments beside owning code, never in source-scanning tests. Judge animations by eye.
- A join test runs the server's real graph on Node (`owners`, `tests/main-owners.ts`) with a real quark process, waits on events alone, uses its own home and ends every process with its scope. Existing suites live in `tests/main-runtime.test.ts`, `tests/main-joins.test.ts` and `tests/*-join.test.ts`; another needs maintainer approval.
