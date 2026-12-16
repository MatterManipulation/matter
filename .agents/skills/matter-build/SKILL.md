---
name: matter-build
description: Matter's standards for building Matter and the quarks it ships, beyond AGENTS.md: the product lens, design, correctness, tests, UI, agent-facing text and writing. Use before changing code, documentation or guides in this repository, and when judging whether a change is good enough to land.
---

# Building Matter

`AGENTS.md` holds the repository's boundaries and invariants; this skill holds the standards beyond them. Read what the change touches: [effect.md](effect.md) for Effect code, [ui.md](ui.md) for anything a person sees, [agent-text.md](agent-text.md) for anything an agent reads, [writing.md](writing.md) for prose. `docs/building-quarks.md` is a concise quark-focused guide shipped in the kit; update it when a quark-facing contract, trap or bar changes, not as a mirror of Matter-internal rules.

## The lens

Matter is everyone's workspace: someone who does not code makes it theirs by asking an agent for quarks. Decide from that person.

- **A frame.** Matter is a sturdy, fast frame that holds quarks, runs them and makes them easy to build.
- **Host test.** Put code in Matter only when it needs the host: process ownership, deadlines, caller identity, permissions, confirmations or window streams. Everything else belongs in a quark or an external package. `@matter/ui` holds primitives and conversation parts, never standalone widgets or content renderers.
- **Agents and people do the same things**, with approval for some. Within `AGENTS.md`'s security boundaries, quarks and outside agents can do what Matter and its agent do, through the same parts and SDK. Every act on work ships with its tool in the same change; view-only controls (read or unread, folds) get none.
- **A limit names what it protects.** Never refuse an act for who asks: let the person decide on a card showing caller, operation and what changes. Keep a limit on callers, input, size, delay or results only where it protects the person, a security boundary or an upstream, and say which.
- **The person decides.** Label every part of Matter and keep it in view. When anything the person chose or owns fails (a quark, source, key or file), tell them plainly so they act. Retry the same target at most; never swap in a fallback, rewrite their data or restart, update or act on a computer unasked. Never hand them a technical choice (file format, protocol, library).
- **Visual taste is the maintainer's call.** Shell code reads theme roles and settings, never the active backdrop. Intro and backdrops stay out of core size or complexity judgments.

## Design

Lean, predictable, maintainable and testable, with bad states unrepresentable.

- **Less machinery.** Simpler flows and concepts win; the best change may write no code. Before adding a cache, marker file, second record, reconciliation or retry layer, state what the person loses with the plain rule ("a restart interrupts; work resumes when opened") and build it only for a real loss. Rare cases get a plain failure.
- **Nothing for later, nothing for before.** Build what callers use today; registries, factories, wrappers and flags wait for a second user. No backwards-compatibility machinery (`AGENTS.md`, Working locally). Delete dead exports, branches, fallbacks, comments and allowlists with the feature.
- **In scope.** Build only what was asked. Name and park issues found in another layer; never patch them in passing.
- **One owner** for every fact, limit, list, mapping and decision; one job has one way and one name. Place each module where its meaning lives, and move invariant comments with their code.
- **Unrepresentable states.** Prefer structure where wrong states cannot be expressed: tagged unions over optional pairs, required fields where the host always provides them, strict boundary parsing that fails closed, and ordering enforced by types or acquisition.
- **Cascades mean redesign.** When a change drags other layers in, or reviews keep catching bugs on one seam, redesign the seam instead of adding another guard. Store decisions and compute what follows.
- **Sturdy and explainable.** If a feature needs more than a couple of lines to explain, or breaks on platform quirks, tool formats or user settings, simplify it, fail safe, or drop it and state the limit.
- **Verifiable.** Prove claims on every claimed platform with a test or measurement; redesign what is hard to verify, or state why it stays.
- **Per engine, by its signal.** Ship an agent feature on every engine with a structured signal for it, state the limit where an engine lacks one, and never block one engine on another or work around unused quirks.
- **Proportionate security.** Size the risk first (who reaches it, what it reaches, how data leaves), fix the concrete part at once, and add platform machinery only when warranted. Users are non-technical, so security must hold by default.
- **Comments and lint.** Comment non-obvious invariants and consequences, never narration or history; prefer a type or test when enforceable. Restructure code to satisfy lint; any suppression is one targeted line explaining why.

## Correctness

Most frequent review defects first:

- **Stale across `await`.** Capture identity, generation or revision before `await` and check it after, before writing or showing. Set busy guards before the first `await`, and serialize one-at-a-time work through one lane. Late or out-of-order events never overwrite newer state or revive finished work.
- **Settle.** Every start, stop, cancel, quit and failure path ends what it began, releases what it holds and clears busy state. Cancellation travels through every hop, nothing registers after stop, and caches, registrations and temp copies go with their owner.
- **Shown is true.** Draw or publish nothing before it opens, keep busy and stale visible until fresh data arrives, and show each failure once with a working recovery.
- **Failures stay failures.** Only a missing file may mean empty; any other read error is a coded, visible failure. Caught errors leave visible failure state with no spinner turning and no step marked done. Never treat them as success or absence, block unrelated work or clear another owner's failure. Aborted or timed-out work has an unknown outcome, never "nothing ran".
- **Exact record.** Bind requests, answers and writes to the record and revision the person saw through every hop (`AGENTS.md`, confirm-then-act). Enforce each rule once in the single dispatch path.
- **Hooks.** Put effect logic that needs fresh values without re-running in React's `useEffectEvent`, never a ref copied each render.
- **Every platform.** Paths, commands and user-facing words hold on macOS, Linux and Windows alike.
- **Built packages.** Bump `PACKAGE_EPOCH` in `src/installer/package-runtime.ts` when an old built package can no longer run on this Matter or lacks output Matter or an agent now needs, so installed quarks rebuild after update. Leave it alone when old packages still work.
- **Data that grows** with use lives in SQLite, the quark's pinned dependency: transactions, constraints and queries instead of rewritten files and stored copies.

## Tests

- **Proof is not a permanent test.** Prove every fix (a temporary test, repro command, or before/after capture), report the result, and delete the temporary test before committing unless it clears the keep bar. Zero new tests is normal for a narrow fix.
- **Keep bar.** Commit a permanent test only when both hold: it catches a realistic regression that TypeScript, schemas, Biome and existing tests miss, and either normal users would hit it badly enough to hotfix or it guards a high-consequence area (security/permissions/secrets, data loss/home formats, process safety, stuck/lost runs, protocol/SDK contracts, or a documented budget/render-cost guard). Extend an existing file or table instead of adding a file for one fix; skip UI polish, copy, layout/threshold/scroll/focus tweaks and exotic edges.
- **One layer, observable behaviour.** No end-to-end or browser-driven tests (join tests are the exception). Verify responses, codes, persisted state, requests and rendered output, never mock calls or message prose. Test pure logic without a UI; query UI by role, label and visible text, never markup or class names.
- **Prove it can fail.** Break the code once to see a new test fail, make fixtures differ wherever the test distinguishes them, and delete shallow tests. A live engine proves plumbing once; deterministic tests prove behaviour. Proving pointer presses needs hit-testing at the point or a real input event (`element.click()` reaches through overlays).
- **Fake time, skip IO and source scans.** Fake time instead of sleeping, and unit-test pure parsers and rules around processes, sockets and files instead of the IO itself. Keep conventions in comments beside owning code, never in source-scanning tests. Judge animations by eye.
- **Join tests** run the server's real graph on Node (`owners`, `tests/main-owners.ts`) with a real quark process, wait on events alone, use their own home and end every process with their scope. Existing suites live in `tests/main-runtime.test.ts`, `tests/main-joins.test.ts` and `tests/*-join.test.ts`; another needs maintainer approval.
