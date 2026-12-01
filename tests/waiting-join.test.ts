// A message typed while its computer is away, end to end over real sockets at
// 127.0.0.1: the page's connection to the Studio goes, the person's Send makes a
// waiting message and nothing leaves the page; the Studio comes back on a new
// door, the message goes under its ID, and the Studio's journal (a real session
// and its feed behind the door) holds it once, though it went twice.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import type { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { deviceOf, type ReachingDevice } from "../src/renderer/bridges.ts";
import { PROBE_LIMIT_MS } from "../src/renderer/come-back.ts";
import type { Connection } from "../src/renderer/connections.ts";
import { type ReachLife, reach } from "../src/renderer/reach.ts";
import type { AgentWindowRequest } from "../src/sdk/agent-controls.ts";
import { outboxOf } from "../src/ui/conversation/outbox.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { fed } from "./fed-session.ts";
import { wholeFiles } from "./home.ts";
import { served } from "./served-door.ts";

const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000ab",
  name: "studio",
  icon: "desktop" as const,
};
const MATTER = { kind: "matter" } as const;

it.effect(
  "away, Send, back: the waiting message goes under its ID, and the journal holds it once",
  () =>
    Effect.gen(function* () {
      const studio = yield* fed();
      const run = Effect.runPromiseWith(yield* Effect.context<never>());
      let requests = 0;
      /** The Studio's door: its conversation's sends go to its feed, as main's do. */
      const door = makeDoor<Connections>(() => {});
      door.read("matter.computer", Effect.succeed(STUDIO));
      door.answer("matter.presence", () => Effect.void);
      door.answer("matterAgent.conversation.request", (_address: unknown, request: unknown) =>
        Effect.promise(async () => {
          requests += 1;
          const { op: _op, ...message } = request as Extract<AgentWindowRequest, { op: "send" }>;
          await run(studio.feed.person(message));
          return { ok: true };
        }),
      );
      let open = yield* Effect.promise(() => served(door));
      const own = deviceOf(desktopBridge(), undefined);
      if (own.computers.kind === "none") throw new Error("This device reaches no computer");
      const device: ReachingDevice = {
        ...own,
        computers: {
          ...own.computers,
          ticket: async () => {
            const given = open.start();
            if (given.kind !== "app") throw new Error("Not an app's start");
            return { door: given.door, ticket: given.ticket };
          },
        },
      };
      // A probe's limit that runs out only when the test says; no try again by itself.
      const probes: (() => void)[] = [];
      const life: ReachLife = {
        after: (ms, then) => {
          if (ms === PROBE_LIMIT_MS) probes.push(then);
          return () => {};
        },
        shows: () => true,
        focused: () => true,
        onPresence: () => () => {},
        onNetwork: () => () => {},
        random: () => 0,
      };
      const told = yield* Queue.unbounded<Connection>();
      const reacher = reach(
        { ...STUDIO, origin: "https://studio.example.ts.net:4000" },
        device,
        "this-build",
        {
          state: () => {},
          connection: (now) => {
            if (now) Queue.offerUnsafe(told, now);
          },
          trying: () => {},
        },
        life,
      );
      yield* Effect.addFinalizer(() => Effect.sync(reacher.stop));
      const first = yield* Queue.take(told);
      expect(first.state.kind).toBe("live");
      // The Studio goes: its probe runs out, and the page holds it away.
      probes.at(-1)?.();
      expect((yield* Queue.take(told)).state.kind).toBe("away");
      yield* Effect.promise(() => open.close());
      // The person's Send while it is away: a waiting message, nothing sent.
      const outbox = outboxOf(STUDIO.id, MATTER);
      const going = {
        message: { id: "waited-1", text: "Ship it" },
        at: Date.now(),
        standing: { state: "waiting" } as const,
      };
      outbox.add(going);
      expect(requests).toBe(0);
      // Back on a new door: the page tries now, and holds it live again.
      open = yield* Effect.promise(() => served(door));
      reacher.tryNow();
      const back = yield* Queue.take(told);
      expect(back.state.kind).toBe("live");
      const agent = back.agent;
      if (!agent) throw new Error("The Studio's connection has no agents");
      // It goes under its own ID; a second window's try finds it on its way.
      const send = () =>
        outbox.deliver(
          going.message.id,
          ({ message }) => agent.conversation.request(MATTER, { op: "send", ...message }),
          () => ({ files: [], gluons: [], missing: [] }),
        );
      yield* Effect.all([Effect.promise(send), Effect.promise(send)], { concurrency: 2 });
      expect(requests).toBe(1);
      // Counted once all has settled: one turn of it, one record.
      const connection = yield* studio.opened;
      const turn = yield* Queue.take(connection.prompts);
      yield* studio.finish(connection, turn.turn);
      yield* studio.whenView((view) => !view.running && view.queued.length === 0);
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      expect(yield* studio.recordsOf("waited-1")).toHaveLength(1);
      yield* Effect.promise(() => open.close());
    }).pipe(Effect.provide(wholeFiles)),
);
