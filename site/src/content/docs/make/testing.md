---
title: Testing
summary: Test your quark's logic, tools and services with Matter's kit.
---

## Run the quark in a test

The first test of the starter's `test/starter.test.ts` (the whole file, with four more tests covering input validation, Matter's search, missing items and concurrent removals, is in every quark [`matter-quark new`](/docs/make/first-quark#2-make-the-quark) makes):

```ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { List } from "../src/service.js";

it.effect("the window and agents change one list, which the quark keeps in its data folder", () =>
  Effect.gen(function* () {
    // This quark's folder, wherever the tests run from, with a list kept from before.
    const quark = yield* runQuark({
      folder: join(import.meta.dirname, ".."),
      data: {
        // A stored file is its version, 1 here, and its data. This fixture is
        // plain data: it stringifies.
        // @effect-diagnostics-next-line globalJsonInEffect:off
        "list.json": JSON.stringify({
          version: 1,
          data: {
            items: [{ id: "kept", title: "Kept", done: false, at: "2026-01-01T00:00:00.000Z" }],
          },
        }),
      },
    });
    // The window adds one and ticks it off; an agent adds another.
    const added = yield* quark.call(List.add, { title: "From the window" });
    yield* quark.call(List.setDone, { ids: [added.id], done: true });
    yield* quark.agent.call(List.add, { title: "From an agent" });
    expect(yield* quark.agent.call(List.items)).toMatchObject([
      { title: "From an agent", done: false },
      { title: "From the window", done: true },
      { title: "Kept" },
    ]);
    // A malformed file must still fail this test with JSON's own error.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    const kept = JSON.parse(
      yield* Effect.promise(() => readFile(join(quark.dataDir, "list.json"), "utf8")),
    );
    expect(kept.data.items).toHaveLength(3);
  }),
);
```

Run the tests with `matter-quark test`, or one file with `matter-quark test test/starter.test.ts`. Keep decisions in pure functions, and test those directly.

A quark whose stored shape changed tests its migration the same way: `data` gives it a file of an older version, `quark.dataDir` holds the migrated file and its copy, and a migration that fails leaves each call `QUARK_NOT_RUNNING` with the file as it was. The `stored` example has all three.

## Choose a runner

| | `runQuark(options?)` | `startQuark(Definition, options?)` |
| --- | --- | --- |
| Runs | The built quark, in real processes, in a temporary home | Its `start`, in the test's own process |
| Clock | The live one | The test's: `TestClock.adjust("1 minute")` moves a `Poller` |
| Your own services | As written | Replaced with `provide`, a test layer |
| Commands | Yes | Yes, ended with the test's scope |
| `Web` | Scripted by the `web` option. No page loads. | No |
| Allowed actions | Refused while off, checked again around confirmations | Refused while off; `permit` changes them |
| Providers | `providers: [folder]` builds and starts them beside it | Replaced with `provide` |

Both answer the same handle. The test's scope ends the run and removes the home.

## What the handle does

| `quark.` | Is |
| --- | --- |
| `call(Service.method, input)` | A call from its window |
| `agent.call(Service.method, input)` | An agent's tool call, followed to the end |
| `agent.mcp(name, input)` | The raw result an agent reads |
| `read(Service.state)` | The state now |
| `until(Service.state, holds)` | The state once `holds` is true of it |
| `restart` | A new run on the same data: `yield* quark.restart` |
| `permit(permission, on)` | The person turning an allowed action on or off |
| `asked`, `notified`, `opened` | What reached the person |
| `dataDir` | Its data folder |

A failure comes through Effect's error channel: `Effect.result(…)` or `Effect.flip(…)` reads it.

## Stand in for the person

| Option | Sets |
| --- | --- |
| `permissions` | The allowed actions on as it starts, such as `{ send: true }`. All are off otherwise. |
| `answer(asked)` | How each confirmation is answered: `"confirmed"`, `"cancelled"`, `{ decision, note?, inputValue?, alternative? }`, or an Effect of one of those. Without it, a confirmation card closes unanswered as its call ends. |
| `data` | Files in the data folder as it starts, by name (`runQuark`) |
| `secrets` | Secret values before the backend starts (`runQuark`) |

A consumer that carries its provider's contract in `contracts/<id>` ([Use one](/docs/make/other-quarks#use-one)) builds and tests without the provider installed; `runQuark({ providers: [folder] })` builds and starts the provider from its folder beside it.

## Test its window

Use `testWindowPort()` and `run.window(…)` from `@matter/testing`—never `@matter/ui/host`, which `matter-quark check` refuses. Its `set` supplies state, `calls` records requests, and `fail` or `hold` controls their replies. The starter's window test, `test/window.test.tsx` in your quark's folder, shows a removal whose answer arrives after its row disappears.

The whole API is in `node_modules/@matter/testing/.kit/api.ts`.
