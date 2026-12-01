import { defineQuark, implement, Person, Poller, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { notificationOf } from "./reminders.js";
import { type Reminder, Reminders } from "./service.js";

export default defineQuark({
  services: [Reminders],
  start: Effect.gen(function* () {
    const reminders = yield* State.stored(Reminders.state, {
      file: "reminders.json",
      initial: { due: [] },
    });
    // A check reads which reminders are due; its tell says them to the
    // person, which keeps checks running while no window is on screen.
    const check = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const { due } = yield* reminders.get;
      return { now, due: due.filter((r) => Date.parse(r.at) <= now) };
    });
    const tell = (checked: Exit.Exit<{ now: number; due: readonly Reminder[] }>) =>
      Effect.gen(function* () {
        if (Exit.isFailure(checked)) return;
        const { now, due } = checked.value;
        const notification = notificationOf(due);
        if (!notification) return;
        yield* Person.notify(notification);
        yield* reminders.change((draft) => {
          draft.due = draft.due.filter((r) => Date.parse(r.at) > now);
        });
      });
    const checkNow = yield* Poller.every("10 seconds", check, { tell });
    return [
      implement(Reminders, {
        state: reminders,
        remind: Effect.fn(function* ({ title, inMinutes }) {
          const now = yield* Clock.currentTimeMillis;
          const reminder = { title, at: new Date(now + inMinutes * 60000).toISOString() };
          yield* reminders.change((draft) => {
            draft.due.push(reminder);
          });
          yield* checkNow;
          return reminder;
        }),
      }),
    ];
  }),
});
