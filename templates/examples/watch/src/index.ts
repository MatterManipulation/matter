import { defineQuark, implement, Person, Poller, State } from "@matter/sdk/backend";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { type Check, Watch } from "./service.js";
import { Site } from "./site.js";

export default defineQuark({
  services: [Watch],
  provide: Site.layer,
  start: Effect.gen(function* () {
    const site = yield* Site;
    const watch = yield* State.stored(Watch.state, { file: "watch.json", initial: { checks: [] } });
    const keep = (check: Check) =>
      watch.change((draft) => {
        draft.checks = [check, ...draft.checks].slice(0, 50);
      });
    const check = Effect.gen(function* () {
      const at = DateTime.formatIso(yield* DateTime.now);
      // A failed check is kept and still fails, so the next waits longer.
      const note = yield* site.status.pipe(
        Effect.tapError((down) => keep({ at, ok: false, note: down.message })),
      );
      const up = { at, ok: true, note };
      yield* keep(up);
      return up;
    });
    // It tells the person when the site goes down or comes back, so it keeps checking off screen.
    const checkNow = yield* Poller.every("1 minute", check, {
      tell: (now, before) =>
        before && Exit.isSuccess(now) !== Exit.isSuccess(before)
          ? Person.notify({
              title: Exit.isSuccess(now) ? "The site is back" : "The site is down",
              key: "site",
            })
          : Effect.void,
    });
    return [
      implement(Watch, {
        state: watch,
        checks: () => Effect.map(watch.get, (s) => s.checks),
        checkNow: () => checkNow,
      }),
    ];
  }),
});
