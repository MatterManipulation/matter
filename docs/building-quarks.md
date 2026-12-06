# Building quarks

The standards a quark is built and reviewed to. [The quark contract](quark-contract.md) says what the kit does and refuses; this page says what good work in a quark is. It is distilled from Matter's own standards and changes with them.

## Design

- Decide from the person: someone who may not code, who makes Matter theirs with quarks. When something they chose or own fails (a source, a key, a file), say so plainly and let them act. Retry the same thing at most; never swap in another target or default, rewrite their data or decide for them. A technical choice handed to them (a file format, a protocol, a library) is a question they can't answer.
- Agents and people do the same things. Every act on the work a window offers has its agent tool, in the same change. What only arranges the person's own view (read or unread, a fold) gets none. Approvals stay the person's: answering a card, typing a secret, granting trust. No caller is refused for who it is. A limit on who may act, or on an input, size, delay or result set, stays only where it protects the person, a security boundary or an upstream, and says which.
- Explainable. A feature that takes more than a line or two to explain isn't designed yet: simplify it or drop it.
- Less machinery. Simpler machinery, flows and concepts win; the best change may write no code. Before a cache, marker file, second record, reconciliation or retry layer, state what the person loses with the plain rule ("a restart interrupts; work resumes when opened"), and build the mechanism only for a real loss. A rare case gets a plain failure, not code.
- Nothing for later, nothing for before. Build what a caller uses today; a registry, factory, wrapper or flag waits for its second user. No machinery for backwards compatibility. When a feature goes, its exports, branches, fallbacks and comments go with it.
- In scope. The change is what was asked, with no scope creep. An issue met in another layer mid-task is named and parked, never patched in passing.
- Verifiable. A test or a measurement shows it works on every platform it claims. A fix proven only by a run on someone's screen, or by "should work the same way", isn't verified. If something is hard to verify, find a design that isn't.
- Sturdy or not at all. A feature that can break legitimate use (a platform quirk, a tool's output format, the person's settings) isn't worth building: state the limit instead. Prefer designs that fail safe.
- Cascades mean redesign. When a change drags other layers in, or review rounds keep finding bugs in one seam, the design is the bug. Keep what was decided and compute what follows, rather than storing both.
- Unrepresentable. Tagged unions over optional pairs, required members where they are always provided, input parsed at the boundary and failing closed.
- One owner for every fact, limit, list, mapping and decision; the rest import it. One job has one way and one name. Moved code takes its invariant comments along.
- Comments record non-obvious invariants and consequences, not narration or history. Restructure code to satisfy lint; a suppression is one line saying why the rule doesn't apply.
- Proportionate security. Size a risk (who reaches it, what it reaches, how anything leaves), fix the cheap concrete part at once. A quark's people understand little of what happens under the hood: it has to be secure for them.
- Structured state comes from structured signals. Where a heuristic over free-form output is unavoidable, make it explicit and cover it with real fixtures.

## Correctness

Where reviews find the most defects, most frequent first:

- Stale. Capture the identity or revision before an `await`, or a `yield*` that can wait, and check it after, before writing or showing. Set a busy guard before the first wait; send one-at-a-time work through one serial lane. A late event never overwrites newer state or revives finished work.
- Hooks. Logic an effect runs that must see the latest values goes in `useEffectEvent`, never a ref copied each render.
- Exact record. A request, answer or write stays bound to the record and revision the person saw, through every hop. Confirm-then-act carries the reviewed identifier forward and refuses on drift; it never re-resolves the target. A rule is enforced once, in the one dispatch path.
- Failures stay failures. A missing file may mean empty; any other read error is a coded, visible failure. A caught error leaves its state visible, with no spinner turning and no step marked done. It never reads as success or absence, blocks unrelated work or clears another owner's failure.
- Settle. Every start, stop, cancel and failure path ends what it began, releases what it holds and clears its busy state. Nothing registers after stop.
- Shown is true. Nothing is drawn before it has opened; busy and stale show until fresh data arrives; each failure shows once, with a recovery that works.
- Every platform. Paths, commands and the words people read hold on macOS, Linux and Windows.
- Versioned stored shapes. A stored shape that changes raises its `version` and brings each older version to it in `migrate`; a database does the same in `PRAGMA user_version`, copied before each step. A file from a newer version, or in no format the quark wrote, is refused unchanged with a coded failure.
- Data that grows with use lives in SQLite (the quark's own pinned dependency): transactions, constraints and queries, not rewritten files or stored copies.
- Identity is explicit, never read from a name, title, path or position.

## Effect

Quarks are written in Effect 4. Effect's guide for agents is `LLMS.md` in its repository, at the version Matter pins; read it, and Effect's source, when unsure of an API: names moved from Effect 3.

- Scopes are lifetimes: run, call, subscription. Anything started (process, watcher, subscription) is acquired in the scope it lives for with `acquireRelease`.
- No classes holding mutable state; state is a `Ref`, `SubscriptionRef` or a `State`.
- Handlers are `Effect.fn(function* …)` with no name.
- Fork with `Effect.forkScoped` or `Effect.forkIn(scope)`, or `Quark.background` for work that outlives its call. `forkChild` dies with its handler; `forkDetach` escapes every scope.
- No `run*` inside Effect code. A window's event handler runs an effect once, at the edge.
- Wrap one native call with `Effect.promise` when no refusal is expected, or `Effect.tryPromise({ try, catch })` mapping an expected refusal to its typed failure; never a bare `tryPromise` or a rethrowing `catch`.
- Several native steps that move the only copy of something (a swap, a copy then a delete) are one uninterruptible unit, with a comment saying what holds when it ends.
- Failures: every expected one is a `CodedError` whose class owns its words, declared on the method. A failure sends the data its caller can't have without reading the sentence (a path, an ID, a count). A defect is a bug; never catch one into a coded failure, and a cause holding both is a defect. Wrapping an unknown failure keeps `cause: Schema.Defect()`; the message never comes from `String(cause)`, and a native error's `code` never becomes a domain code. Interrupted work's outcome is unknown unless it never started.
- Schemas at every boundary: wire, stored files, settings, tool inputs. Decode strictly (`onExcessProperty: "error"`); wire types stay JSON-representable and bounded.
- Concurrency is explicit (`concurrency: n`) and bounded; queues are bounded and overflow fails visibly. A call's deadline is its method's `timeout`, which doesn't count the person's time on a card; `Effect.timeout` would.
- Traps: `vi.useFakeTimers` freezes every Effect timer running at the time, so test Effect code on `TestClock`. `runPromise` rejects with the failure value itself. Prefer `Stream.fromAsyncIterable` over a manual iterator, whose `return()` can wait on a pending `next()`. Stored bytes follow the schema: field order is the schema's; `Schema.optional` where writers may pass `undefined`, `optionalKey` where they never do; `Schema.Trim` refuses untrimmed values on write; arrays a consumer changes need `Schema.mutable`. `Schema.Struct({})` accepts any value: a method with no input declares none. String limits use `Schema.isMaxCodePoints`.
- Code taken from T3 Code (MIT) starts with `// Adapted from T3 Code (MIT, © T3 Tools Inc.): <path>` and T3 is named in `THIRD-PARTY-NOTICES.md`. Its relaxations (fallbacks the person didn't choose, scripts run in web pages for agents) stay out.

## Tests

- Proof is not a permanent test. Prove every fix (a temporary test, a repro command, or before/after captures), report the result, and delete the temporary test before committing unless it clears the keep bar. Zero new tests is normal for a narrow fix.
- Keep bar. Commit a permanent test only when both hold: it catches a realistic regression that TypeScript, schemas, lint, and existing tests miss, and either normal users would hit it badly enough to hotfix or it guards a high-consequence area (security/permissions/secrets, data loss/stored formats, process safety, stuck/lost runs, protocol/SDK contracts, or a documented budget guard). Extend an existing file or table instead of creating a standalone file for one fix; leave out UI polish, copy, layout/threshold/scroll/focus tweaks, and exotic edges.
- Test externally observable behaviour: answers, codes, persisted state, requests, rendered output. Never that a mock was called as told. A message's prose stays free to change.
- Logic lives in pure functions tested without a window. Window tests find elements by role, label and visible text, never markup or class names.
- No test that restates the implementation or can't fail: break the code once and watch a new test fail. Fixtures differ wherever the test tells them apart. A test that proves nothing is deleted.
- A claim that a control takes a pointer press needs a hit-test at its point or a real input event; `element.click()` reaches through overlays.
- Time is faked, never waited on. `it.effect` runs on `TestClock`; `it.live` only for real processes or sockets. No sleeps, polling loops, per-test timeouts or retries: await the `Deferred`, take from the `Queue`, wait for the persisted state. A flaky test is fixed, not retried.
- Test at the lowest layer that fails without the change. Unit tests cover the pure rules around processes, sockets and files, not the IO itself.
- No end-to-end tests: no flow through the whole app and no browser driving windows. Each test exercises one layer and fails for one reason.
- A convention lives in a comment beside its code, never in a test that scans source. Animations are judged by eye.

## The window

- The bar is the best product people know for the task. Done means you'd put your name on it after using it in a dev Matter, dark and light, narrow and wide, at a phone's width, in every state: empty, waiting, failed, long content.
- For what a person does with agents, T3 Code is the reference for feel: calm, tight, one thing at a time, every agent's state at a glance. Take its parts and density where they fit, drawn in Matter's look.
- Build from `@matter/ui`, so a quark's sidebar, form or conversation reads as Matter's. Colours, fonts and motion come from the theme's roles and tokens.
- The ten-second test: someone new, shown a view with no menu opened, can say what it is for, where their things are, what to do first and how to get back. No intro, tour or coach marks; first open shows something real, and an empty space says in one line what goes there and offers the act.
- One layout for every quark that keeps items: the items in a `SidebarLayout`'s sidebar at every width, parts of the open item under it, the work in the middle and largest, panels about the selection in its end panel. The open item's row lies on the accent's tint, never an accent strip or border.
- The conversation is a place to act; the window is for deep work. An item's quick acts (keep or discard, tick, pick, undo) go in its card and its gluon's pane.
- The person's words. Say what happened and what they can do. Codes, raw output, stack traces, paths and developer vocabulary stay off the screen; they travel in the failure's report. No reassurance line under a failure. Words standard in the person's field stay ("context", "upstream", "stash" in a developer tool).
- An action is a plain verb and its object ("Rename thread", "Generate name"); never chatty, "for me", "magic" or "smart". A kind is named by what the person knows ("iOS simulators"), and a new name never collides with one they already know.
- A choice shows as its control: a setting's current value is in the menu or switch that changes it. Looking is not choosing: a preview changes nothing until the press.
- Text only when it changes the next action. One short line per card, row or option. Nothing shows twice on a screen. A control whose effect isn't plain from its words says it where it opens, not only on hover.
- In place: what the person can act on from where they are opens there, as a menu or a popover, not in Settings or a new window.
- Set-up says how: where the person must do something outside Matter (a token, a sign-in), the window says what is needed and how, and offers the agent for the rest. What is set up once works every time.
- A view's acts are said once, in one `WindowActions`: Matter draws the page's one act as a button and the title's as glyphs on a computer, and all of them in the title's sheet on a phone. Never a second set of controls for a phone. One that is off says why; one under way is `busy`, and a read never is; a failure shows on the page.
- What a phone's thumb needs most on a page (its search, its keys, its one act) is a `WindowDock`, one for a side: at the foot there, and nothing on a computer. Never a second copy of it elsewhere on the page.
- Small, well-placed controls. An always-there action (new, search, filter) is a small icon button with a tooltip in its part's head or foot. Controls side by side are one height and one kind. At most one filled button per screen.
- Sides and page are one surface: `SidebarLayout`'s panels lie on the window's ground, set apart by one quiet line; no slab, tint or second line. A frame is the least that still says what belongs together; no ring round a ring.
- Settings pages: one column of about 680 px, centred; a row is a name and its control on one line, with one short line of effect where it isn't self-evident; group headings are `SettingsCard` titles; many choices are a menu that previews as the pointer moves.
- Missing shows nothing: absent optional content leaves no placeholder.
- Holds up: long names wrap or truncate with the full text on hover; nothing is cut while there is room; nothing scrolls sideways or jumps as data arrives; what appears on hover lies over free room; every control has a unique accessible name; focus returns where it came from.
- No wait without a sign of it. A press changes what is seen at once; long work shows progress. A wait said in words is `<ListState tone="loading">`: its words and Matter's stepping dots, shown once the wait has lasted 400 ms and kept at least 400 ms, its room kept meanwhile. Dependent actions wait for the first status.
- Lists that grow with the person's data get instant search, and a type filter when entries have types.
- Animations are smooth while something happens, cost nothing at rest, and stop while the window is hidden and under reduced motion.
- A call lives in what outlasts its change: a row that disappears as its own action succeeds unmounts before the answer, so the call goes in the list, which hands each row its action (the starter's `ui/index.tsx`).
- Glyphs are `Icon` or `IconFrame` from `@matter/ui`, at 12, 14 or 16 px, the colour of the words beside them. Accent marks only what is chosen or on; a glyph that repeats its words goes.
- Inline `style` carries only per-instance values; hover and focus live in CSS.

## What agents read

Tool descriptions, schemas, failure guidance, skills, cards and anything sent to an agent.

- Every line costs every session. Each fact is said once, where the reader makes that choice, or left to the error that enforces it.
- A tool does one act; an input that turns it into another act is a second tool. A family of acts a person would call one thing can stay one. Its description says what it is for and when to use it; its fields' meanings go in its schema; recovery goes in the failure's `guidance` (`agentGuidance` when an agent's step isn't the person's).
- A skill's one-line description says when to use it in the person's words, not the quark's: an agent picks the skill from that line alone, so prove it with a plain ask that never names the quark. Its body stays generic (order of calls, limits, what not to do); taste and defaults live in the quark.
- Progressive: list-then-read tools; a skill's body read when needed. Page what grows (a log, a list, a diff) only where the next call is obvious; one thing is answered whole, or cut with a note.
- A call's line (`describe`) is what the person reads to approve it: the act first, the thing by its name, then what changes ("Move Launch to Done"). One line, nothing the title already says.
- Lean results: what the agent acts on, once per answer, no field repeated per item, no echo of the input.
- Honest guidance names what the quark knows for sure and where to look. Nothing promises a reply, wake-up or result the code doesn't deliver.
- Speak as the host giving context, never like an injected user turn. Skills give direction and the traps, not a recipe for one case, and have the agent tell someone who may not code what happened in plain words.
- Check agent text by watching an agent: in a dev Matter of its own home, give Matter's agent a plain request, read what it did in `<home>/agent/transcript.jsonl`, and fix what it had to guess. Judge on a capable model, never tune for a small one. Live runs prove plumbing; behaviour is proved by deterministic tests.

## Writing

Docs, comments, commit messages, UI copy and agent text.

- One idea per sentence, plain verbs, concrete nouns. The specific claim over the grand one. "Only", "never" and "always" only where the code enforces them, checked against the line that controls them.
- Cut: "not X, but Y" contrasts, lists of three by reflex, clause chains, trailing "-ing" clauses, reassurance tails, hedges, vague-grand words (seamless, powerful, robust, leverage), restating a heading or what the reader just saw, summaries, bold and bullets where a sentence would do.
- Docs: diagrams and little prose, never walls of text.
- The README is for someone choosing and using the quark; `AGENTS.md`, `DESIGN.md` and `docs/` for building it. A change to behaviour updates the tool descriptions, guidance, skill, `quark.json`'s description and guides, and the docs in the same commit.
- When a name changes, grep for the old one.

## Reviewing

- Pin the target (a commit or range) and read its intent. Findings are about the change; an older problem counts only when the change worsens, depends on or copies it. A later round reviews only what changed since.
- Look hardest at, in this order: stale state across every wait; drift in docs, guides, tool descriptions, skill and README, and each sentence a person reads against the code; settle on start, stop, cancel and crash; one owner (grep each literal, list and mapping the change adds; a second way to do one job); every `catch`, fallback and status filter; identity and boundaries (input not parsed, a limit that protects nothing, a boundary failing open); the exact record from what the person saw to the write; weight; tests (name the bug each new one catches); representable states; the Effect rules above; then platform paths and words, stored formats, every UI state (a narrow window, an action offered before it can work), and the token cost of agent text.
- Verify before reporting: trace each value back to the code that decides it, reproduce it or read the deciding line at the pinned commit, and label each finding verified or plausible. State the scenario. Check siblings of each instance.
- Leave out style that changes no behaviour, taste on looks (a broken state is a finding), choices already recorded as decided, guarantees whose machinery would be fragile, requests for permanent tests on UI polish/exotic edges/ephemerally proved narrow fixes, and refactors with no failure behind them.
- Sort what you find: fix what a person or an agent would plausibly hit in normal use, or what crosses a security boundary; one that needs a forced ordering, a deleted file or a restart at the exact moment is a line in the not-done list.
- Report most severe first: P1 lost data, a security boundary crossed, a broken flow; P2 wrong behaviour in a real scenario; P3 drift, a test that proves nothing, needless weight. Each finding a line or two: `file:line`, what goes wrong, the scenario, the direction of the fix, verified or plausible. A fork in what the person sees is the owner's call, listed apart. Say what you ran.
