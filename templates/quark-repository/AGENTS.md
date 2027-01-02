# AGENTS.md

Build against the installed Matter kit. A fix or a small change needs this folder's source and `matter_quark_guide`'s topic for it (`checking` when something fails), no other docs. For a part you haven't used, search `node_modules/@matter/sdk/.kit/docs/quark-contract.md`, never read it whole; the nearest example shows the shape. A whole new quark is built and reviewed to `building-quarks.md` beside it.

- With `<Matter home>/bin` on PATH, `npm run format; npm run validate` formats, type-checks, tests and lints in seconds: wait for it in the one call (`npm install` first only without `node_modules`). `matter-quark link` refreshes editor links. Install a source folder with `matter_quark_install_folder`.
- What the window can do, agents can: a new method gets a `tool`.
- Declare services, settings and commands in `src/service.ts`, implement them in `src/index.ts`; declare places in `ui/views.ts`, draw them in `ui/index.tsx`.
- Import Effect by module: `import * as Effect from "effect/Effect"`.
- In `start`, fork with `Effect.forkScoped` (the scope is the run's); a handler's work that must outlive its call is `Quark.background(work)`. Use a service through its static helpers (`Quark.background`, `Poller.every`).
- A wrapped failure keeps `cause: Schema.Defect()`.
- Use `Poller.every`, never a schedule or timer.
- String limits count code points.
- Tests use `it.effect`; timed tests use the test clock. Window tests (`// @vitest-environment jsdom`) use `@matter/testing` (`testWindowPort`, `testClient`, `testFrame`, `testPeers`, `testGluons`, `testWebPages`, `testLoopback`), never `@matter/ui/host`.
- Contracts live in the provider's `public/`, imported as `@matter/<provider>`; list the version in `uses`. Carry the one you use: copy the provider's `public/` whole to `contracts/<provider>` and name it in `package.json` as `"@matter/<provider>": "file:./contracts/<provider>"`, so the quark installs and passes its check with no provider installed.
