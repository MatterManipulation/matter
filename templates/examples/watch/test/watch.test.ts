import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark, startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import definition from "../src/index.js";
import { SiteDown, Watch } from "../src/service.js";
import { Site } from "../src/site.js";

it.effect("keeps checks and shares them with agents", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: join(import.meta.dirname, ".."),
      data: {
        // This fixture is plain data: it stringifies.
        // @effect-diagnostics-next-line globalJsonInEffect:off
        "watch.json": JSON.stringify({
          version: 1,
          data: { checks: [{ at: "2026-01-01T00:00:00Z", ok: false, note: "Before" }] },
        }),
      },
    });
    const state = yield* quark.until(Watch.state, (s) => s.checks.length > 1);
    expect(state.checks).toMatchObject([{ ok: true }, { ok: false, note: "Before" }]);
    expect(yield* quark.agent.call(Watch.checks)).toEqual(state.checks);
  }),
);

it.effect("a failed check is kept, and a change notifies off screen", () =>
  Effect.gen(function* () {
    const status = yield* Ref.make<Effect.Effect<string, SiteDown>>(Effect.succeed("Up"));
    const quark = yield* startQuark(definition, {
      provide: Layer.succeed(Site, { status: Effect.flatMap(Ref.get(status), (read) => read) }),
    });
    yield* quark.until(Watch.state, (s) => s.checks.length === 1);
    yield* Ref.set(status, Effect.fail(new SiteDown({ status: 503 })));
    yield* TestClock.adjust("1 minute");
    const down = yield* quark.until(Watch.state, (s) => s.checks.length === 2);
    expect(down.checks).toMatchObject([{ ok: false }, { ok: true, note: "Up" }]);
    expect(quark.notified).toMatchObject([{ key: "site" }]);
  }),
);
