import { expect, it } from "@effect/vitest";
import { startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import Quark from "../src/index.js";
import { SiteDown, Watch } from "../src/service.js";
import { Site } from "../src/site.js";

it.effect("keeps each check, and tells the person once when the site goes down", () =>
  Effect.gen(function* () {
    const up = yield* Ref.make(true);
    const quark = yield* startQuark(Quark, {
      provide: Layer.succeed(Site, {
        status: Ref.get(up).pipe(
          Effect.filterOrFail(
            (isUp) => isUp,
            () => new SiteDown({ status: 503 }),
          ),
          Effect.as("Up"),
        ),
      }),
    });
    yield* quark.until(Watch.state, (s) => s.checks.length === 1); // the check it makes as it starts
    yield* Ref.set(up, false);
    yield* TestClock.adjust("1 minute");
    yield* quark.until(Watch.state, (s) => s.checks.length === 2);
    expect((yield* quark.read(Watch.state)).checks.map((c) => c.ok)).toEqual([false, true]);
    expect(quark.notified.map((n) => n.title)).toEqual(["The site is down"]);
  }),
);
