// Matter's card turning an undecided allowed action on, as a quark under
// test meets it through Matter's real host and endpoint (`runQuark`): who
// meets it, what it says, and that the quark sees nothing of the call until
// the person's yes. The card's queue, the door's answer and the file are the
// join's (`permission-card-join.test.ts`).
import { resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { PersonAnswer } from "../src/testing/index.ts";
import { runQuark } from "../src/testing/index.ts";
import { Notes } from "./fixtures/permission-card-probe/src/service.ts";

const options = {
  folder: resolve("tests/fixtures/permission-card-probe"),
  providers: [resolve("tests/fixtures/one-card-provider")],
};

/** The person, holding each card until the test answers it: `shown` hears
 * each as it shows, by its title. */
const heldPerson = Effect.gen(function* () {
  const shown: string[] = [];
  const waiting = new Map<string, Deferred.Deferred<PersonAnswer>>();
  const seen = new Map<string, Deferred.Deferred<void>>();
  const of = <A>(map: Map<string, Deferred.Deferred<A>>, title: string) => {
    const found = map.get(title) ?? Deferred.makeUnsafe<A>();
    map.set(title, found);
    return found;
  };
  return {
    shown,
    answer: (card: { readonly title: string }) =>
      Effect.gen(function* () {
        shown.push(card.title);
        yield* Deferred.succeed(of(seen, card.title), undefined);
        return yield* Deferred.await(of(waiting, card.title));
      }),
    /** Waits for the card titled `title` to show. */
    sees: (title: string) => Deferred.await(of(seen, title)),
    /** Answers the card titled `title`. */
    says: (title: string, answer: PersonAnswer) => Deferred.succeed(of(waiting, title), answer),
  };
});

const EDIT = "Turn on “Change your notes” for Notes?";

it.live(
  "an agent's call of an undecided action shows Matter's card, and the quark sees nothing of it before the yes",
  () =>
    Effect.gen(function* () {
      const person = yield* heldPerson;
      const quark = yield* runQuark({ ...options, answer: person.answer });
      const call = yield* Effect.forkScoped(
        quark.agent.call(Notes.add, { title: "Launch", token: "s3cret" }),
      );
      yield* person.sees(EDIT);
      expect(quark.asked.map(({ input }) => input)).toEqual([
        {
          title: EDIT,
          rows: [],
          confirmLabel: "Turn on and do this",
          declineLabel: "Keep off",
          deliberate: true,
        },
      ]);
      // Nothing of the quark's ran for the card, its describer included.
      expect(yield* quark.read(Notes.log)).toEqual({ started: [], ran: [], described: [] });
      yield* person.says(EDIT, "confirmed");
      expect(yield* Fiber.join(call)).toBe("add Launch s3cret");
      // On now, for every tool it covers: no card asks again.
      expect(yield* quark.agent.call(Notes.rename, { title: "Plan" })).toBe("rename Plan");
      expect(quark.asked).toHaveLength(1);
      expect(yield* quark.read(Notes.log)).toMatchObject({
        started: ["add Launch", "rename Plan"],
        ran: ["add Launch s3cret", "rename Plan"],
      });
    }),
);

it.live(
  "for a tool that asks itself, Matter's card only turns it on: its handler starts only after that yes, then asks",
  () =>
    Effect.gen(function* () {
      const person = yield* heldPerson;
      const quark = yield* runQuark({ ...options, answer: person.answer });
      const call = yield* Effect.forkScoped(quark.agent.call(Notes.publish, { title: "Launch" }));
      yield* person.sees(EDIT);
      expect(quark.asked[0]?.input).toMatchObject({
        confirmLabel: "Turn on",
        declineLabel: "Keep off",
      });
      expect((yield* quark.read(Notes.log)).started).toEqual([]);
      yield* person.says(EDIT, "confirmed");
      // The quark's own card follows, asked by its handler, which has started now.
      yield* person.sees("Publish Launch?");
      expect(yield* quark.read(Notes.log)).toMatchObject({ started: ["publish Launch"], ran: [] });
      yield* person.says("Publish Launch?", "confirmed");
      expect(yield* Fiber.join(call)).toBe("publish Launch");
      expect(person.shown).toEqual([EDIT, "Publish Launch?"]);
    }),
);

it.live("Keep off: nothing runs, and the next call is refused with no card", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ ...options, answer: () => "cancelled" });
    const kept = yield* Effect.flip(quark.agent.call(Notes.add, { title: "Launch" }));
    expect(kept).toMatchObject({
      _tag: "PERMISSION_OFF",
      message: "“Change your notes” stays off for Notes, and agents can't ask for it again.",
    });
    expect(yield* Effect.flip(quark.agent.call(Notes.rename, { title: "Plan" }))).toMatchObject({
      _tag: "PERMISSION_OFF",
    });
    expect(yield* Effect.flip(quark.call(Notes.add, { title: "Plan" }))).toMatchObject({
      _tag: "PERMISSION_OFF",
    });
    expect(quark.asked).toHaveLength(1);
    expect(yield* quark.read(Notes.log)).toEqual({ started: [], ran: [], described: [] });
  }),
);

it.live(
  "a card nobody answers leaves the action undecided: nothing ran, and a later call asks again",
  () =>
    Effect.gen(function* () {
      // No answer given: the card closes unanswered.
      const quark = yield* runQuark(options);
      expect(yield* Effect.flip(quark.agent.call(Notes.add, { title: "Launch" }))).toMatchObject({
        _tag: "PERMISSION_OFF",
        message: "No answer: “Change your notes” is still off for Notes, and nothing ran.",
      });
      yield* Effect.flip(quark.agent.call(Notes.add, { title: "Launch" }));
      expect(quark.asked.map(({ input }) => input.title)).toEqual([EDIT, EDIT]);
      expect(yield* quark.read(Notes.log)).toEqual({ started: [], ran: [], described: [] });
    }),
);

it.live(
  "no card for a window's call, a call a quark makes within one, or an action its setup holds",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ ...options, answer: () => "confirmed" });
      // The person's own window.
      expect(yield* Effect.flip(quark.call(Notes.add, { title: "Launch" }))).toMatchObject({
        _tag: "PERMISSION_OFF",
      });
      // Within an agent's call: Card provider's "Let agents act" is undecided.
      expect(yield* quark.agent.call(Notes.relay)).toBe("relay PERMISSION_OFF");
      // Its account isn't added: posting waits for it, and no card offers it.
      expect(yield* Effect.flip(quark.agent.call(Notes.post))).toMatchObject({
        _tag: "PERMISSION_OFF",
      });
      expect(quark.asked).toHaveLength(0);
      expect((yield* quark.read(Notes.log)).started).toEqual(["relay"]);
    }),
);

it.live("a provider's allowed action is a test's to turn on as it starts, and off as it runs", () =>
  Effect.gen(function* () {
    // Both quarks have an action "act": only the provider's is turned.
    const quark = yield* runQuark({
      ...options,
      providerPermissions: { "one-card-provider": { act: true } },
    });
    expect(yield* quark.call(Notes.relay)).toBe("relay counted");
    yield* quark.permitProvider("one-card-provider", "act", false);
    expect(yield* quark.call(Notes.relay)).toBe("relay PERMISSION_OFF");
  }),
);

it.live(
  "one card at a time asks for an action: a second call is told so, and another action asks a card of its own",
  () =>
    Effect.gen(function* () {
      const person = yield* heldPerson;
      const quark = yield* runQuark({ ...options, answer: person.answer });
      const add = yield* Effect.forkScoped(quark.agent.call(Notes.add, { title: "Launch" }));
      yield* person.sees(EDIT);
      expect(yield* Effect.flip(quark.agent.call(Notes.rename, { title: "Plan" }))).toMatchObject({
        _tag: "PERMISSION_ASKED",
      });
      const SHARE = "Turn on “Share your notes” for Notes?";
      const share = yield* Effect.forkScoped(quark.agent.call(Notes.share, { title: "Launch" }));
      yield* person.sees(SHARE);
      expect(person.shown).toEqual([EDIT, SHARE]);
      yield* person.says(SHARE, "confirmed");
      yield* person.says(EDIT, "cancelled");
      expect(yield* Fiber.join(share)).toBe("share Launch");
      expect(yield* Effect.flip(Fiber.join(add))).toMatchObject({ _tag: "PERMISSION_OFF" });
      expect(yield* quark.read(Notes.log)).toMatchObject({
        started: ["share Launch"],
        ran: ["share Launch"],
      });
    }),
);

for (const on of [true, false] as const)
  it.live(
    `turned ${on ? "on" : "off"} in Settings while its card waits, the parked call ends without running`,
    () =>
      Effect.gen(function* () {
        const person = yield* heldPerson;
        const quark = yield* runQuark({ ...options, answer: person.answer });
        const call = yield* Effect.forkScoped(
          Effect.flip(quark.agent.call(Notes.add, { title: "Launch" })),
        );
        yield* person.sees(EDIT);
        yield* quark.permit("edit", on);
        expect(yield* Fiber.join(call)).toMatchObject({ _tag: "PERMISSION_CHANGED" });
        expect((yield* quark.read(Notes.log)).ran).toEqual([]);
      }),
  );

it.live("Matter never asks a tool's describer for a call while its action isn't on", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ ...options, answer: () => "cancelled" });
    // Undecided: no line, and the quark heard nothing of the call.
    expect(yield* quark.agent.describe(Notes.add, { title: "Launch" })).toBeUndefined();
    // Kept off on Matter's card, which says the call in Matter's own words.
    yield* Effect.flip(quark.agent.call(Notes.add, { title: "Launch" }));
    expect(yield* quark.agent.describe(Notes.add, { title: "Launch" })).toBeUndefined();
    expect((yield* quark.read(Notes.log)).described).toEqual([]);
    // On: the quark says its calls again.
    yield* quark.permit("edit", true);
    expect(yield* quark.agent.describe(Notes.add, { title: "Launch" })).toBe("Add “Launch”");
    expect((yield* quark.read(Notes.log)).described).toEqual(["Launch"]);
  }),
);

it.live("a quark stopped while its card waits grants nothing and runs nothing", () =>
  Effect.gen(function* () {
    const person = yield* heldPerson;
    const quark = yield* runQuark({ ...options, answer: person.answer });
    const call = yield* Effect.forkScoped(
      Effect.flip(quark.agent.call(Notes.add, { title: "Launch" })),
    );
    yield* person.sees(EDIT);
    yield* quark.stop;
    yield* person.says(EDIT, "confirmed");
    expect(yield* Fiber.join(call)).toMatchObject({ _tag: "QUARK_CHANGED" });
  }),
);
