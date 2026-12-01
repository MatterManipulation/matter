import { defineQuark, implement, Person, State } from "@matter/sdk/backend";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { Postman } from "./postman.js";
import { AlreadySent, Outbox } from "./service.js";

export default defineQuark({
  services: [Outbox],
  provide: Postman.layer,
  start: Effect.gen(function* () {
    const postman = yield* Postman;
    const outbox = yield* State.stored(Outbox.state, {
      file: "outbox.json",
      initial: { sent: [] },
    });
    // One send at a time: the same message can't pass the check twice.
    const lane = yield* Semaphore.make(1);
    return [
      implement(Outbox, {
        state: outbox,
        send: Effect.fn("Outbox.send")(function* (message) {
          const { sent } = yield* outbox.get;
          if (sent.some((s) => s.to === message.to && s.text === message.text))
            return yield* new AlreadySent({ to: message.to });
          yield* Person.confirm({
            title: `Send to ${message.to}?`,
            rows: [{ label: "Message", value: message.text }],
            confirmLabel: "Send",
          });
          // What the person approved is what goes: nothing is looked up again.
          yield* postman.deliver(message);
          const done = { ...message, at: DateTime.formatIso(yield* DateTime.now) };
          yield* outbox.change((draft) => {
            draft.sent.unshift(done);
          });
          return done;
        }, lane.withPermit),
      }),
    ];
  }),
});
