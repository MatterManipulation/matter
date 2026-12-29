# How Matter writes Effect

Effect 4 (`4.1.2`, pinned per `AGENTS.md`): `effect/rpc` and `effect/reactivity` are unstable and may break in a minor release, so upgrades are standalone changes with tests. Read Effect's `LLMS.md` (4.1.2) and source when unsure, because names moved from Effect 3 (`Context.Service`, `Layer.effect`, `Schema.TaggedError`, `effect/rpc`, `effect/reactivity`). Architecture lives in `docs/architecture.md`.

## Shape

- **Scopes are lifetimes.** Host, then quark run, then call or subscription. Acquire processes, watchers, timers and subscriptions with `acquireRelease` in their owning scope; no `onStop` lists or manual cleanup. Single-operation file handles use `Effect.acquireUseRelease` so closing keeps its typed failure.
- **Forks:** `Effect.forkScoped` or `Effect.forkIn(scope)` only. Never `forkChild` (dies with its handler) or `forkDetach` (escapes every scope).
- **One native call, one wrapper.** Use `Effect.promise` when no refusal is expected, or `Effect.tryPromise({ try, catch })` mapping expected refusals to typed failures; never bare `tryPromise` or a rethrowing `catch`. A native file call that keeps its refusal is `fileStep` (`src/file-step.ts`). Keep sequencing, recovery and cleanup in Effect, never inside an async callback.
- **Absent means none:** put `ifMissing(none)` (`src/file-step.ts`) right after the native step; a stream uses `Stream.catchIf` with `missingFile` (`src/sdk/files.ts`). Keep other failures typed, or turn their cause into a defect when the caller expects only absence.
- **Writes into a folder its scope removes** use `tryPromiseToEnd` (`src/settled-promise.ts`) or an uninterruptible native Effect so interruption waits before the folder goes.
- **A change made of several native steps is one unit with a stated end.** Where the steps move the only copy of something (a swap, copy then delete, pointer written last), make the group uninterruptible with a comment stating what holds when it ends: the thing is in its old place or its new one, never only in a folder a release removes. Joining each call is not enough.
- **No `runPromise` inside Effect code.** Edges (Electron handlers, React event handlers, Node callbacks) run effects once through the owning runtime.
- **One runtime per process, one layer graph per quark run.** Never build a runtime per call or component. Bind window atoms per run with `bound()` (`src/sdk/window/atoms.ts`) so a new run never reads prior atoms.
- **Services** are `Context.Service` classes with `@matter/...` keys built by `Layer.effect` (scoped acquisition inside). A service owns its state and exposes `layer` and `layerTest`, not `…Live`.
- **State** is a `Ref`, `SubscriptionRef` or stored `State`, never a class hiding mutable state behind methods.
- **Names:** Matter service methods use `Effect.fn("Service.method")(function* …)` to name spans; quark handlers use unnamed `Effect.fn(function* …)` because Matter's dispatcher makes no per-call span and logs failures as `<service>.<member>`.
- **Subpath imports only:** `import * as Schema from "effect/Schema"`, never `from "effect"`. The shell shares Effect with windows by subpath, and lint and quark checks refuse the barrel.

## Failures

- Expected failures are `CodedError` classes (`AGENTS.md`, Errors and identity), defined beside what raises them; promise code throws them. Declare every failure a method can return.
- Send only fields the caller did not pass and cannot get without parsing prose (path, URL, ID, count, list); mark sentence-only fields `unsent` (`docs/architecture/sdk-and-channel.md`).
- Re-raise failures from another process, stored record or earlier failure with `matterFailureOf`, never by typing out a code.
- Defects (`Effect.die`, thrown errors) are bugs logged with cause and shown as unexpected failures. A cause holding both a typed failure and a defect is a defect (`catchTag` skips it); map it as one at the boundary.
- Wrap unknown failures as `cause: Schema.Defect()` on the coded error; never derive messages from `String(cause)`, catch a defect into a coded failure, or turn a native error's `code` into a domain code.
- Interruption is neither failure nor success: its outcome is unknown unless work never started.

## Schemas

- Use Effect Schema at every boundary (wire inputs and outputs, stored files, settings, tool inputs). Decode strictly (`onExcessProperty: "error"`), with JSON-representable wire types (`Schema.optionalKey`, finite numbers, bounded strings and arrays).
- Derive manifest and tool JSON Schemas from Effect Schemas, never by hand.

## Time and concurrency

- Pacing goes through `Pace` and `Poller` (`AGENTS.md`, Upstream load), never bare `Schedule`, `setInterval` or sleep loops.
- Keep concurrency (`concurrency: n`) and queues bounded, with overflow failing visibly.
- Deadlines that pause while a person decides use Matter's active-time deadline, not `Effect.timeout`.

## Tests

- `@effect/vitest`: run `it.effect` on `TestClock` with `TestClock.adjust`; use `it.live` only for real processes or sockets.
- No sleeps, polling loops, per-test timeouts or retries. Await `Deferred`, take from `Queue`, or wait for persisted state; fix flaky tests instead of retrying.
- Test at the lowest layer that fails without the change, through observable behaviour ([SKILL.md](SKILL.md), Tests).
- Use `it.effect.prop` over Schema arbitraries where cheap (wire codecs, delta engine).

## Traps

- `vi.useFakeTimers` freezes Effect's default global `setTimeout` clock; test Effect code on `TestClock` or real timers.
- `runPromise` rejects with the failure value itself, preserving coded errors at edge facades.
- An SDK iterator's `return()` can wait on a pending `next()`. Prefer `Stream.fromAsyncIterable` (which does not await `return()` while pulling) or match that rule so scope finalizers run.
- Stored bytes follow schema order; use `Schema.optional` where writers may pass `undefined` (`optionalKey` only when they never do); `Schema.Trim` refuses untrimmed writes; arrays consumers mutate need `Schema.mutable`.
- `Schema.Struct({})` matches any value even with `onExcessProperty: "error"`. Declare no input for zero-argument methods or tools; add a check when an empty object is required.
- Count string limits in code points (`Schema.isMaxCodePoints`), not UTF-16 units (`Schema.isMaxLength`), or emoji breaks loading.

## Adapted code

Code adapted from another project keeps, on its file's first line, the line naming that project, its licence, its holder and the path it came from (`// Adapted from <project> (<licence>, © <holder>): <path>`). That line is never removed, and the project's notice stays in `THIRD-PARTY-NOTICES.md`.

## Diagnostics

`effect-diagnostics.json` holds the single `@effect/tsgo` ruleset (floating effects, missing `return yield*`, timers and `run*` inside Effect, untyped failures outside tests, duplicate Effect copies). A quark's `matter-quark check` and build refuse them (`src/sdk/build/type-check.ts` reads the file), and `tsconfig.json`, `pnpm typecheck` and `validate` share it. Keep unstable API notices off and all remaining diagnostics on; add no new ones.
