import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { Connection } from "../src/door/connection.ts";
import { Connections } from "../src/door/connections.ts";
import { writeFailure } from "../src/home/file.ts";
import { NotificationAnswers } from "../src/home/notifications.ts";
import type { ConfirmationDecision, ConfirmationInput } from "../src/sdk/confirmations.ts";
import type { QuarkNotification } from "../src/sdk/notifications.ts";
import {
  QUARK_NOTIFICATIONS_PER_MINUTE,
  type UnseenNotification,
} from "../src/sdk/notifications.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { installedQuark, quarkLogsInto, quarkStates, quietAttention } from "./main-parts.ts";
import { heardOn, testSides } from "./test-connection.ts";

const TITLES: Record<string, string> = { deadlines: "Deadlines", pages: "Pages" };

interface Asked {
  quark: { id: string; title: string };
  input: ConfirmationInput;
  notification: QuarkNotification | undefined;
  /** Its question was taken back: its scope ended. */
  withdrawn: boolean;
  /** The person answers. */
  decide(decision: ConfirmationDecision): Effect.Effect<void>;
  /** The person answers, and what follows from it has run. */
  answer(decision: ConfirmationDecision): Effect.Effect<void>;
}

/** Matter's notifications with main's parts as plain records: the questions
 * put to the person, the cards shown in Matter's window, how often the person
 * was drawn to Matter, the quarks' logs. Matter is in front, its front window
 * no quark's, until a test says otherwise. */
const notifying = (answers: Record<string, boolean> = {}) =>
  Effect.gen(function* () {
    const asked: Asked[] = [];
    const logs: string[] = [];
    const at = {
      focused: true,
      /** The queue refuses every question, as when too many of a quark's wait. */
      busy: false,
      saveFails: false,
      /** What a save waits for, as a slow disk holds it. */
      saving: undefined as Deferred.Deferred<void> | undefined,
      drawn: 0,
    };
    const store = { current: { ...answers } as Record<string, boolean> };
    const answersLayer = Layer.succeed(NotificationAnswers, {
      current: Effect.sync(() => store.current),
      // As the home keeps them: an answer holds once it is written.
      set: (quarkId, allowed) =>
        Effect.gen(function* () {
          if (at.saving) yield* Deferred.await(at.saving);
          if (at.saveFails)
            return yield* writeFailure("notifications.json", new Error("disk full"));
          store.current = { ...store.current, [quarkId]: allowed };
        }),
      collect: (kept) =>
        Effect.sync(() => {
          store.current = Object.fromEntries(
            Object.entries(store.current).filter(([id]) => kept(id)),
          );
        }),
    });
    const states = yield* quarkStates(
      Object.entries(TITLES).map(([id, title]) =>
        installedQuark({ id, installation: id, revision: "r1" }, title),
      ),
    );
    /** The quark is removed. */
    const remove = (installation: string) =>
      Ref.update(states.installed, (now) =>
        now.filter((each) => each.installation !== installation),
      );
    const desk = Layer.mergeAll(
      states.layer,
      quarkLogsInto(logs),
      quietAttention({
        nudge: Effect.sync(() => {
          at.drawn += 1;
        }),
      }),
      Connections.layer,
    );
    // Main's queue as the person meets it: a card waits until they answer,
    // or closes unanswered as its asker stops waiting.
    const queue = Layer.succeed(Confirmations, {
      ask: (input, quark, _caller, waiting, notification) =>
        Effect.gen(function* () {
          if (at.busy) return { decision: "busy" as const };
          const decision = yield* Deferred.make<ConfirmationDecision>();
          const ended = yield* Deferred.make<void>();
          const entry: Asked = {
            quark,
            input,
            notification,
            withdrawn: false,
            decide: (answer) => Effect.asVoid(Deferred.succeed(decision, answer)),
            answer: (answer) =>
              Effect.andThen(Deferred.succeed(decision, answer), Deferred.await(ended)),
          };
          asked.push(entry);
          waiting?.();
          return yield* Effect.map(Deferred.await(decision), (answer) => ({
            decision: answer,
          })).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                entry.withdrawn = true;
              }),
            ),
            Effect.ensuring(Deferred.succeed(ended, undefined)),
          );
        }),
      snapshot: Effect.succeed([]),
      changes: Stream.empty,
      closeInstallation: () => Effect.void,
      closeComputer: () => Effect.void,
    });
    const context = yield* Layer.build(
      QuarkNotices.layer.pipe(Layer.provideMerge(Layer.mergeAll(answersLayer, desk, queue))),
    );
    // Matter's window, as a connection whose focus is the test's to say,
    // where what everyone is shown is heard.
    const { sides, heard } = testSides();
    const connections = Context.get(context, Connections);
    const window = yield* connections.open("window", {
      ...sides,
      presence: () => ({ visible: true, focused: at.focused }),
    });
    const raw = Context.get(context, QuarkNotices);
    const notifications = {
      ...raw,
      inFront: (quarkId: string | null) =>
        raw.inFront(quarkId).pipe(Effect.provideService(Connection, window)),
    };
    const unseen = Effect.map(notifications.view, (view) =>
      view.unseen.map((each) => each.notification.title),
    );
    /** Each log line's quark and level, as `deadlines info`. */
    const logged = () => logs.map((line) => line.slice(0, line.indexOf(":")));
    const shown = () =>
      heardOn(heard, "matter.notifications.onShow").map(
        ([unseen]) => (unseen as UnseenNotification).notification.title,
      );
    const say = (title: string, more: Partial<QuarkNotification> = {}, quark = "deadlines") =>
      notifications
        .receive({ id: quark, installation: quark, revision: "r1" }, { title, ...more })
        .pipe(Effect.catch((failure) => Effect.succeed(failure)));
    /** A save that waits until it is let go. */
    const heldSave = Effect.gen(function* () {
      const saving = yield* Deferred.make<void>();
      at.saving = saving;
      return Deferred.succeed(saving, undefined);
    });
    const ask = (index: number) => {
      const found = asked[index];
      if (!found) throw new Error(`No question ${index} was asked`);
      return found;
    };
    return {
      notifications,
      connections,
      raw,
      remove,
      asked,
      ask,
      logs,
      logged,
      at,
      store,
      unseen,
      shown,
      say,
      heldSave,
    };
  });

it.effect("a quark's first notification asks the person once; allowed, its newest shows", () =>
  Effect.gen(function* () {
    const { asked, ask, store, shown, unseen, logged, say } = yield* notifying();
    yield* say("Report due");
    yield* say("Report due in an hour");
    // Asked in the quark's own place in the queue, which its asks can't overflow for others.
    expect(asked.map(({ quark, notification }) => [quark.id, notification?.title])).toEqual([
      ["deadlines", "Report due"],
    ]);
    expect(shown()).toEqual([]);
    yield* ask(0).answer("confirmed");
    expect(store.current).toEqual({ deadlines: true });
    expect(shown()).toEqual(["Report due in an hour"]);
    expect(logged()).toEqual(["deadlines info", "deadlines info"]);
    yield* say("Report overdue", { body: "Since 9:00" });
    expect(asked).toHaveLength(1);
    expect(shown()).toEqual(["Report due in an hour", "Report overdue"]);
    expect(yield* unseen).toEqual(["Report due in an hour", "Report overdue"]);
  }),
);

it.effect("a quark the person said no to shows nothing, and its log says so once", () =>
  Effect.gen(function* () {
    const { asked, ask, store, shown, logged, say } = yield* notifying();
    yield* say("Report due");
    yield* ask(0).answer("cancelled");
    yield* say("Report overdue");
    yield* say("Report still overdue");
    expect(store.current).toEqual({ deadlines: false });
    expect(asked).toHaveLength(1);
    expect(shown()).toEqual([]);
    expect(logged()).toEqual(["deadlines info", "deadlines info"]);
  }),
);

it.effect("a question left unanswered keeps no answer, and the next notification asks again", () =>
  Effect.gen(function* () {
    const { asked, ask, store, shown, logged, say } = yield* notifying();
    yield* say("Report due");
    yield* ask(0).answer("timeout");
    expect(store.current).toEqual({});
    expect(shown()).toEqual([]);
    yield* say("Report overdue");
    expect(asked).toHaveLength(2);
    expect(logged()).toEqual(["deadlines info", "deadlines info", "deadlines info"]);
  }),
);

it.effect(
  "a question the queue refuses, as too many of the quark's wait, isn't held: its log says so, and its next notification asks again",
  () =>
    Effect.gen(function* () {
      const { asked, ask, at, logs, shown, say } = yield* notifying();
      at.busy = true;
      yield* say("Started");
      expect(asked).toEqual([]);
      expect(logs.at(-1)).toMatch(/^deadlines info: .*too many .*asks again/);
      at.busy = false;
      yield* say("Started, really");
      expect(asked.map(({ notification }) => notification?.title)).toEqual(["Started, really"]);
      yield* ask(0).answer("confirmed");
      expect(shown()).toEqual(["Started, really"]);
    }),
);

it.effect(
  "an answer Matter couldn't save isn't acted on: the quark's log says why, and its next notification asks again",
  () =>
    Effect.gen(function* () {
      const { asked, ask, at, logs, shown, store, say } = yield* notifying();
      at.saveFails = true;
      yield* say("Report due");
      yield* ask(0).answer("confirmed");
      expect(shown()).toEqual([]);
      expect(store.current).toEqual({});
      // The line says why, in the failure's own words.
      expect(logs.at(-1)).toMatch(/^deadlines warn: .*\(Matter couldn't save that\).*asks again/);
      at.saveFails = false;
      yield* say("Report overdue");
      expect(asked).toHaveLength(2);
      yield* ask(1).answer("confirmed");
      expect(shown()).toEqual(["Report overdue"]);
    }),
);

it.effect("a quark removed while its answer is being saved is shown nothing", () =>
  Effect.gen(function* () {
    const { notifications, ask, shown, unseen, say, heldSave, remove } = yield* notifying();
    const letGo = yield* heldSave;
    yield* say("Report due");
    yield* ask(0).decide("confirmed");
    yield* remove("deadlines");
    yield* letGo;
    yield* notifications.collect(() => false);
    expect(shown()).toEqual([]);
    expect(yield* unseen).toEqual([]);
  }),
);

it.effect(
  "a card asked for a quark that is removed closes unanswered, and its answer is never saved",
  () =>
    Effect.gen(function* () {
      const { notifications, ask, store, shown, say } = yield* notifying();
      yield* say("Report due");
      expect(ask(0).withdrawn).toBe(false);
      yield* notifications.collect(() => false);
      expect(ask(0).withdrawn).toBe(true);
      // Answered after it was taken back: nothing hears it.
      yield* ask(0).decide("confirmed");
      expect(store.current).toEqual({});
      expect(shown()).toEqual([]);
    }),
);

it.effect(
  "a notification that comes while the answer is being saved waits with it: nothing is asked twice, and the newest shows",
  () =>
    Effect.gen(function* () {
      const { asked, ask, shown, say, heldSave } = yield* notifying();
      const letGo = yield* heldSave;
      yield* say("Report due");
      yield* ask(0).decide("confirmed");
      expect(yield* say("Report due in an hour")).toBe("waiting");
      expect(asked).toHaveLength(1);
      yield* letGo;
      yield* ask(0).answer("confirmed");
      expect(shown()).toEqual(["Report due in an hour"]);
    }),
);

// Fails if the card outlives what it holds: "Let Terminal notify you?" kept
// asking about a command the person had already run in Terminal's window.
it.effect(
  "a question whose notification the person saw in the quark's window is taken back, and none is put while they look there",
  () =>
    Effect.gen(function* () {
      const { notifications, asked, ask, at, store, shown, unseen, logs, say } = yield* notifying();
      yield* say("Matter wants to run printf QA_TWO");
      expect(ask(0).withdrawn).toBe(false);
      // Behind another app, its window in front there: not seen yet.
      at.focused = false;
      yield* notifications.inFront("deadlines");
      expect(ask(0).withdrawn).toBe(false);
      at.focused = true;
      yield* notifications.focused;
      expect(ask(0).withdrawn).toBe(true);
      expect(logs.at(-1)).toMatch(/^deadlines info: .*saw .*asks again/);
      // Looking there, what it says is seen: nothing to ask about.
      expect(yield* say("Matter wants to run printf QA_THREE")).toBe("shown");
      expect(asked).toHaveLength(1);
      // Elsewhere, the next one asks again; nothing was answered or kept.
      yield* notifications.inFront(null);
      yield* say("Matter wants to run printf QA_FOUR");
      expect(asked.map(({ notification }) => notification?.title)).toEqual([
        "Matter wants to run printf QA_TWO",
        "Matter wants to run printf QA_FOUR",
      ]);
      yield* ask(1).answer("confirmed");
      expect(store.current).toEqual({ deadlines: true });
      expect(shown()).toEqual(["Matter wants to run printf QA_FOUR"]);
      expect(yield* unseen).toEqual(["Matter wants to run printf QA_FOUR"]);
    }),
);

it.effect("an answer given before the quark's window came to the front is kept whole", () =>
  Effect.gen(function* () {
    const { notifications, ask, store, say, heldSave } = yield* notifying();
    const letGo = yield* heldSave;
    yield* say("Report due");
    yield* ask(0).decide("confirmed");
    const looking = yield* Effect.forkChild(notifications.inFront("deadlines"), {
      startImmediately: true,
    });
    yield* letGo;
    yield* Fiber.join(looking);
    expect(ask(0).withdrawn).toBe(false);
    expect(store.current).toEqual({ deadlines: true });
  }),
);

it.effect("what shows depends on where the person is looking", () =>
  Effect.gen(function* () {
    const { notifications, at, shown, unseen, say } = yield* notifying({ deadlines: true });
    // In Matter, another window in front: a card, and the notification waits unseen.
    yield* say("In another window");
    expect(shown()).toEqual(["In another window"]);
    expect(at.drawn).toBe(0);
    // Away from Matter: no card; Matter draws the person once, and the
    // notification waits for the mark and its menu.
    at.focused = false;
    yield* say("Away");
    expect(shown()).toEqual(["In another window"]);
    expect(at.drawn).toBe(1);
    expect(yield* unseen).toEqual(["In another window", "Away"]);
    // Back, with its window in front: what it said is seen.
    at.focused = true;
    yield* notifications.inFront("deadlines");
    expect(yield* unseen).toEqual([]);
    yield* say("While looking at it");
    expect(yield* unseen).toEqual([]);
    expect(shown()).toEqual(["In another window"]);
    // Matter behind another app, its window still in front there: kept unseen.
    at.focused = false;
    yield* say("Behind");
    expect(yield* unseen).toEqual(["Behind"]);
    // Coming back to Matter with its window in front sees it.
    at.focused = true;
    yield* notifications.focused;
    expect(yield* unseen).toEqual([]);
  }),
);

// Fails if the person's focus is read from Matter's window alone: they watch
// Matter on a paired phone, and the computer was nudged instead.
it.effect(
  "while a paired page has the person's focus and Matter's window hasn't, a notification is a card, and nobody is drawn",
  () =>
    Effect.gen(function* () {
      const { connections, at, shown, say } = yield* notifying({ deadlines: true });
      at.focused = false;
      yield* connections.open(
        { device: "phone" },
        testSides({ visible: true, focused: true }).sides,
      );
      yield* say("On the phone");
      expect(shown()).toEqual(["On the phone"]);
      expect(at.drawn).toBe(0);
    }),
);

it.effect(
  "a quark is looked at where a connection has it in front and the person's focus, not where one has it in front unfocused",
  () =>
    Effect.gen(function* () {
      const { notifications, raw, at, unseen, say } = yield* notifying({ deadlines: true });
      // The window has it in front, but not the person's focus; another
      // client has their focus, and nothing in front.
      at.focused = false;
      yield* notifications.inFront("deadlines");
      const client = yield* Connection.make({ device: "a-device" }, testSides().sides);
      yield* say("Behind");
      expect(yield* unseen).toEqual(["Behind"]);
      // The focused client brings it to the front: seen.
      yield* raw.inFront("deadlines").pipe(Effect.provideService(Connection, client));
      expect(yield* unseen).toEqual([]);
      yield* say("While the client looks");
      expect(yield* unseen).toEqual([]);
    }),
);

it.effect("a notification with the key of one unseen replaces it", () =>
  Effect.gen(function* () {
    const { unseen, say } = yield* notifying({ deadlines: true, pages: true });
    yield* say("Build 1 of 3", { key: "build" });
    yield* say("Build 2 of 3", { key: "build" });
    yield* say("Page changed", { key: "build" }, "pages");
    expect(yield* unseen).toEqual(["Build 2 of 3", "Page changed"]);
  }),
);

it.effect(
  "more than five notifications a minute are dropped, which the quark's log says once a minute",
  () =>
    Effect.gen(function* () {
      const { shown, logged, say } = yield* notifying({ deadlines: true });
      for (let index = 1; index <= QUARK_NOTIFICATIONS_PER_MINUTE + 2; index++)
        yield* say(`Note ${index}`);
      yield* TestClock.setTime(30_000);
      yield* say("Note 8");
      expect(shown()).toHaveLength(QUARK_NOTIFICATIONS_PER_MINUTE);
      expect(logged()).toEqual(["deadlines warn"]);
      yield* TestClock.setTime(60_000);
      yield* say("A minute on");
      expect(shown().at(-1)).toBe("A minute on");
    }),
);

it.effect("a quark keeps its newest ten unseen notifications", () =>
  Effect.gen(function* () {
    const { unseen, say } = yield* notifying({ deadlines: true });
    for (let index = 1; index <= 12; index++) {
      yield* TestClock.setTime(index * 15_000);
      yield* say(`Note ${index}`);
    }
    expect(yield* unseen).toEqual(Array.from({ length: 10 }, (_, index) => `Note ${index + 3}`));
  }),
);

it.effect("a notification the person acts on is seen", () =>
  Effect.gen(function* () {
    const { notifications, unseen, say } = yield* notifying({ deadlines: true });
    yield* say("Report due", { place: { view: "report", params: { id: "q3" } } });
    yield* say("Report overdue");
    const [first] = (yield* notifications.view).unseen;
    yield* notifications.seen(first?.id ?? "");
    expect(yield* unseen).toEqual(["Report overdue"]);
  }),
);

it.effect("turned off, a quark's unseen notifications go; removed, its answer goes too", () =>
  Effect.gen(function* () {
    const { notifications, store, unseen, asked, ask, say } = yield* notifying({
      deadlines: true,
      pages: true,
    });
    yield* say("Report due");
    yield* say("Page changed", {}, "pages");
    yield* notifications.allow("deadlines", false);
    expect(yield* unseen).toEqual(["Page changed"]);
    expect(store.current).toEqual({ deadlines: false, pages: true });
    yield* notifications.collect((id) => id === "pages");
    expect(store.current).toEqual({ pages: true });
    // Removed, then installed again under its ID: no answer, no limit, so it asks.
    for (let index = 1; index <= 5; index++) yield* say(`Page ${index}`, {}, "pages");
    yield* notifications.collect(() => false);
    yield* say("A new Pages", {}, "pages");
    expect(asked.map(({ quark }) => quark.id)).toEqual(["pages"]);
    // The question open for a quark removed meanwhile is withdrawn.
    expect(ask(0).withdrawn).toBe(false);
    yield* notifications.collect(() => false);
    expect(ask(0).withdrawn).toBe(true);
  }),
);

it.effect("notifications answer with delivery, permission and rate outcomes", () =>
  Effect.gen(function* () {
    const { say, at } = yield* notifying({ deadlines: true });
    expect(yield* say("Now")).toBe("shown");
    at.focused = false;
    expect(yield* say("Later")).toBe("waiting");
    for (let n = 0; n < 3; n++) yield* say("Another");
    expect(yield* say("Past the rate")).toMatchObject({
      code: "NOTIFICATIONS_LIMIT",
      detail: { retryAt: 60_000 },
    });
    expect(yield* (yield* notifying()).say("Needs permission")).toBe("waiting");
    expect(yield* (yield* notifying({ deadlines: false })).say("Declined")).toMatchObject({
      code: "NOTIFICATIONS_OFF",
    });
  }),
);
