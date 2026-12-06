---
name: matter-review
description: How to review a change to Matter or its quarks by Matter's standards: where defects cluster, how to verify a finding, what to leave out, and how to report. Use when reviewing a diff, commit, branch or pull request in this repository, or giving a second opinion on code here.
---

# Reviewing Matter

Standards live in `AGENTS.md` and `matter-build` (`.agents/skills/matter-build/SKILL.md`). Read both, then the `matter-build` files the change touches (`effect.md` for Effect code, `ui.md` for windows, `agent-text.md` for tools and guidance, `writing.md` for documentation and copy).

## Scope

- Pin the target (commit, range or staged diff) and read its intent (commit messages, spec or brief).
- Findings are about the change. A pre-existing problem counts only when the change makes it worse, depends on it or copies it.
- Count defects a person or an agent would meet in ordinary use, or when a change crosses a security boundary as a person meets it. Put forced-ordering, deleted-file or exact-restart ghosts in one line at the report's end.
- In a later round, review only what changed since the last one, and say which earlier findings hold and which are fixed.

## Look hardest at

Ordered by recent defect frequency:

1. **Stale.** At every `await`, ask what can change meanwhile (replace, delete, second call, Stop) and play that interleaving through.
2. **Drift and promises.** Grep documentation, guides, instructions, tool descriptions, `KIT-CHANGES.md`, `CHANGELOG.md`, site and comments for touched names and claims. Verify each user-facing sentence holds in every state it shows in and never promises more than code gives.
3. **Settle.** Walk start, stop, cancel, quit and crash: check what stays running, held or registered, and whether a late event can revive it.
4. **One owner.** Grep new literals, patterns, lists, mappings and types for duplicates or a second way to do one job.
5. **Failures.** Visit every `catch`, fallback and status filter: check what the person sees on failure, whether it stays visible, and whether one owner's success clears another's failure. A catch that only logs, or a display default nothing depends on, is fine.
6. **Identity and boundaries.** Identity inferred from name, title, path or position; unparsed or unescaped external input; a limit without a named protection for the person, a security boundary or an upstream; a boundary failing open.
7. **Exact record.** Follow a request from what the person saw to the write: verify identity and revision survive every hop and one gate sits on the dispatch path rather than per handler.
8. **Weight.** Dead code, a layer with one user, extras nobody asked for, machinery where a plain rule would do.
9. **Tests.** Name the realistic future regression each new test catches and why existing checks miss it; flag any test that fails `matter-build`'s keep bar (delete, fold into an existing file or table, or move down a layer). Check that fixtures differ wherever the test tells them apart.
10. **Representable.** Optional fields that only make sense together, a flag beside a state, members always provided yet optional, unreachable branches.
11. **Effect** (`matter-build/effect.md`):
    - barrel imports from `effect` instead of subpaths; runtimes built per call or component; `run*` inside Effect code; forks other than `forkScoped` or `forkIn`;
    - defects caught as coded failures, mixed causes treated as typed failures, or messages built from `String(cause)`;
    - bare `Schedule` or timers against an upstream instead of `Poller`; a sleep pacing a repeating check outside the quark (sleeps are only for debounce, delay or bounded waits); unbounded concurrency or queues where they can exhaust memory or overwhelm an upstream;
    - `vi.useFakeTimers` around Effect code; UTF-16 string limits; stored schemas whose field order or optionality changes bytes on disk.

Also check when touched:

- Platform-specific paths and wording, stored formats, and the token cost of agent text.
- UI states: empty, waiting, failed, long content, narrow and phone widths, actions enabled before ready.
- **Built packages:** check whether a package built before the change still runs and holds what Matter now reads (if not, bump `PACKAGE_EPOCH`; `scripts/frozen-package.ts` rebuilding `package/` with an unchanged runtime signals a missed bump). Check the `Quark` handle and host messages, `@matter/ui` and the window import map, `manifestSchema`, and package files Matter reads.

## Verify before reporting

- Trace each consumed value back to the code that decides it; the defect often sits outside the diff.
- Reproduce (failing test, command, scripted interleaving) or cite the controlling line at the pinned commit. Label each finding **verified** or **plausible**; plausible never outranks verified.
- State the scenario: inputs or event order and the wrong result.
- Check siblings across other paths, windows and quarks the change touched.

## Leave out

- Style, formatting and naming that change no behaviour.
- Taste on looks, which the maintainer judges; report broken states (unreadable text, overflow, a control that does nothing).
- Choices already recorded in `AGENTS.md`, a spec, code comments or a skill.
- Requests for guarantees whose machinery would be fragile. Report cascading fixes in one seam as a design bug (`matter-build`, Cascades).
- Refactors with no failure behind them. List any worth the maintainer's time separately as optional, with cost.
- Requests for permanent tests on UI polish, copy, layout/focus/scroll/threshold tweaks, exotic edges, or narrow fixes already proved ephemerally.

## Report

- Most severe first. **P1:** lost data, security boundary crossed, broken start or flow. **P2:** wrong behaviour in a real scenario. **P3:** drift, shallow test, needless weight.
- One or two lines per finding: `file:line`, what goes wrong, scenario, fix direction, verified or plausible.
- Separate forks in what the person sees or does as a maintainer call.
- Say what you ran and what you did not. When nothing is worth fixing, say so in one line.
- Keep the report under 3,500 characters; when findings remain, end with `MORE` and send the rest when asked.
