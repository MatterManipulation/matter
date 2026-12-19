# Building quarks

Standards, technical traps and review priorities for building a quark. [The quark contract](quark-contract.md) defines what the kit accepts and refuses; this guide covers how to build well on top of it.

## Product and design

- **Decide from the person.** Assume someone who may not code. When something they own fails (a source, key or file), tell them plainly so they act. Retry the same target at most; never swap in a fallback, rewrite their data or hand them technical choices (file format, protocol, library).
- **People and agents do the same things.** Every act on work in a window ships with its agent tool in the same change; view-only controls (read/unread, folds) get none. Approvals stay the person's. Keep limits on callers, input, size or results only where they protect the person, a security boundary or an upstream, and name which.
- **Lean architecture.** Prefer less machinery, one owner per fact or decision, and unrepresentable states (tagged unions over optional pairs, strict boundary parsing). Build for today's callers with no backwards-compatibility layers. When a seam keeps breaking, redesign it instead of stacking guards. Size security risks early because users depend on safe defaults.

## Correctness and storage

- **Stale across waits.** Capture identity or revision before an `await` or `yield*` and check it after, before writing or rendering. Set busy guards before the first wait and serialize one-at-a-time work through one lane.
- **Settle and failures.** Every start, stop, cancel and failure path releases what it holds and clears busy state; nothing registers after stop. Only a missing file means empty. Any other read error is a coded, visible failure with no spinner turning and no step marked done.
- **Exact record and identity.** Bind requests, approvals and writes to explicit IDs and revisions through every hop; confirm-then-act refuses on drift instead of re-resolving. Never derive identity from names, titles, paths or positions.
- **Hooks and platforms.** Put effect logic that needs fresh values without re-running in React's `useEffectEvent`, never a ref copied each render. Keep paths, commands and copy working on macOS, Linux and Windows.
- **Versioned storage and SQLite.** When a stored shape changes, raise `version` and upgrade older versions in `migrate`. In SQLite, do the same with `PRAGMA user_version` and copy the database before each step. Refuse newer or unknown formats unchanged with a coded failure. Put data that grows with use in SQLite (the quark's pinned dependency), never rewritten files.

## Effect 4

Quarks run on Effect 4. Check Effect's `LLMS.md` and source at the pinned version when unsure: APIs moved from Effect 3.

- **Scopes and state.** Acquire processes, watchers and subscriptions with `acquireRelease` in their lifetime scope (run, call, subscription). Hold mutable state in `Ref`, `SubscriptionRef` or `State`, never classes. Write handlers as unnamed `Effect.fn(function* …)`. Avoid `run*` inside Effect code; run effects once at the UI event edge.
- **Forking.** Use `Effect.forkScoped`, `Effect.forkIn(scope)` or `Quark.background` (for work outliving a call). `forkChild` dies with its handler; `forkDetach` escapes every scope.
- **Native calls and atomicity.** Wrap non-failing native calls in `Effect.promise` and expected refusals in `Effect.tryPromise({ try, catch })`, never bare `tryPromise` or a rethrowing `catch`. Make multi-step moves of the only copy (swap, copy then delete) one uninterruptible unit with an invariant comment.
- **Failures (`CodedError`).** Declare every expected failure on the method as a `CodedError` subclass that owns its message and carries structured data callers need (path, ID, count). Never catch defects into coded failures (a cause holding both a failure and a defect is a defect). Wrap unknown errors with `cause: Schema.Defect()`, never derive messages from `String(cause)`, and never expose native error `code` as a domain code. Interrupted work has an unknown outcome unless it never started.
- **Boundaries and concurrency.** Decode wire, storage, settings and tool inputs strictly (`onExcessProperty: "error"`) with JSON-representable, bounded schemas. Bound concurrency (`concurrency: n`) and queues so overflow fails visibly. Use the method's `timeout` for call deadlines (excludes time on approval cards; `Effect.timeout` would count it).
- **Effect 4 pitfalls:**
  - `vi.useFakeTimers` freezes running Effect timers; test Effect code on `TestClock` (`it.effect`), using `it.live` only for real processes or sockets.
  - `Schema.Struct({})` accepts any value; declare no input schema on inputless methods.
  - Use `Schema.isMaxCodePoints` for string length limits.
  - Stored bytes follow the schema's field order. `Schema.optional` allows `undefined` on write; `optionalKey` forbids it. `Schema.Trim` rejects untrimmed writes; mutable arrays need `Schema.mutable`.
  - `runPromise` rejects with the failure value itself. Prefer `Stream.fromAsyncIterable` over manual iterators whose `return()` can stall on a pending `next()`.
- **Adapted code.** Keep `// Adapted from <project> (<licence>, © <holder>): <path>` at the top and retain notices in `THIRD-PARTY-NOTICES.md`.

## UI and windows

- **Product bar.** Build from `@matter/ui` and theme tokens. Verify in dev Matter across dark and light themes, narrow and wide windows, phone width and all states (empty, waiting, failed, long content). Keep screens calm and free of raw error codes, stack traces, file paths or developer jargon. Show live waiting state (`<ListState tone="loading">`), disable dependent actions until initial status loads, and stop animations while hidden or under reduced motion.
- **`WindowActions` and `WindowDock`.** Declare view actions once in `WindowActions` (Matter renders them on desktop and in the phone sheet) and put primary phone thumb actions in `WindowDock`. Never build duplicate controls for phones. Disabled actions say why; running actions set `busy` (reads never do).
- **`useCall` unmount trap.** `useCall` aborts on unmount, so a row that disappears on success (delete, archive, move) loses its callback. Host the call in the parent list and pass each row its action (see starter `ui/index.tsx`).
- **Holds up everywhere.** Wrap or truncate long names with full text on hover, avoid sideways scroll or layout jumps, give growing lists instant search, use unique accessible names and restore focus on close. Keep hover and focus in CSS; use inline `style` for per-instance values only.

## Agent tools and text

Every token costs every session: say each fact once, where the agent decides.

- **Tools.** One act per tool; an input flag that switches acts belongs in a second tool. State *when* to use the tool in its description, field meanings in its schema, and recovery in failure `guidance` (`agentGuidance` when an agent's next step differs from a person's).
- **Approvals and results.** `describe` writes one approval line: verb and target name first ("Move Launch to Done"). Return lean, list-then-read results without echoing inputs or repeating shared fields. Never promise replies or wake-ups the code does not deliver.
- **Skills.** A skill's one-line description must match a plain user request that never names the quark. A quark may ship only `skills/` (`quark.json`, `icon.svg` and `skills/`, as in `examples/skills`), with no backend or UI. Verify agent behaviour in a dev Matter home by reading `<home>/agent/transcript.jsonl` on a capable model. Update docs, tool descriptions, guidance, skill and README with behaviour changes.

## Tests

- **Proof vs keep bar.** Prove every fix and delete temporary tests unless they clear the keep bar: catching a realistic regression missed by TypeScript, schemas, lint and existing tests, and either hurting normal users badly enough to hotfix or guarding a high-consequence area (security/permissions/secrets, data loss/stored formats, process safety, stuck/lost runs, protocol/SDK contracts, budget guards). Extend existing files; skip UI polish, copy, layout/scroll/focus tweaks and exotic edges.
- **How to test.** Test pure logic without a window; query windows by role, label and visible text. Proving pointer presses needs hit-testing or real input events (`element.click()` reaches through overlays). Assert observable behaviour, never mock calls or message prose. Break the code once to watch new tests fail. Use `TestClock` instead of sleeps, polling or retries; skip end-to-end flows and source-scanning tests.

## Reviewing

- **Scope.** Pin a commit or range and review what changed; flag older issues only when the change worsens, depends on or copies them.
- **Priority order:** stale state across waits; drift across code, docs, tools, skill and README; settle on start, stop, cancel and crash; duplicate owners; `catch`, fallback and status filters; identity and boundary validation; exact record through confirm-then-act; Effect 4 traps; platform paths, stored formats, UI states and agent token cost.
- **Bar and reporting.** Verify each finding against the deciding line, label it `verified` or `plausible` and check siblings. Skip style nits, taste debates and fragile guards for implausible timings. Fix what users or agents plausibly hit or what crosses a security boundary. Report P1 (lost data, security boundary, broken flow), P2 (wrong real-scenario behaviour), P3 (drift, useless tests, needless weight) with `file:line`, scenario and fix direction.
