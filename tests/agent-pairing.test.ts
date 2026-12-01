import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { Connection } from "../src/door/connection.ts";
import { type Approves, Devices, type Pairing } from "../src/door/devices.ts";
import { type TailnetFailure, TailscaleMissing } from "../src/door/tailnet.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentRemoteAccess } from "../src/server/agent-remote-access.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { fakeTailscale, NAME } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const PORT = ADDRESS_PORT;
const ORIGIN = `https://${NAME}:${PORT}`;
const pairing = (token: string): Pairing => ({
  token,
  origin: ORIGIN,
  name: "iPhone, Safari",
  code: CODE,
});
const tokenOf = (link: string) => new URL(link).hash.slice(1);

/** The person's answers to the device's card, in order: yes, no, or none. */
type Answer = boolean | "none";

/**
 * Matter's pairing tool over Devices on a home of its own, through a
 * Tailscale of the test's (its forward turned on unless `off`), with Matter's
 * window as a connection of the test's that records what is pushed to it,
 * while `windowOpen`; the person's answers to the device's card in order;
 * and every log line.
 */
const world = ({
  name,
  off = false,
  funnel = false,
  windowOpen = true,
}: {
  name?: Effect.Effect<string, TailnetFailure>;
  off?: boolean;
  funnel?: boolean;
  windowOpen?: boolean;
} = {}) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("agent-pairing"));
    const logged: string[] = [];
    const context = yield* Layer.build(
      Layer.effectDiscard(
        Devices.use((devices) => devices.listening({ address: PORT, door: PORT })),
      ).pipe(
        Layer.provideMerge(Devices.layerWith(fakeTailscale(name, { funnel }))),
        Layer.provide(HomeFiles.layer),
        Layer.provide(Home.layerTest(home)),
      ),
    );
    const devices = Context.get(context, Devices);
    if (!off && !funnel && !name) yield* devices.serve(true);
    const pushed: [string, readonly unknown[]][] = [];
    // The window shows the sheet, and the device's card is up: each awaited
    // as it happens, never waited out.
    const shown = yield* Deferred.make<string>();
    const carded = yield* Deferred.make<void>();
    const windowScope = yield* Scope.make();
    const window = yield* Connection.make("window", {
      send: (path, args) => {
        pushed.push([path, args]);
        if (path === "matter.devices.onPairAsked")
          Deferred.doneUnsafe(shown, Effect.succeed(String(args[0])));
        return true;
      },
      ask: () => Effect.die(new Error("Nothing asks the window here")),
      presence: () => ({ visible: true, focused: true }),
      report: () => {},
    }).pipe(Scope.provide(windowScope));
    const answers: Answer[] = [];
    const asked: string[] = [];
    const approves: Approves = ({ name: device, code }) => {
      asked.push(`${device} ${code}`);
      Deferred.doneUnsafe(carded, Effect.void);
      const answer = answers.shift() ?? "none";
      return answer === "none" ? Effect.never : Effect.succeed(answer);
    };
    const remote = agentRemoteAccess(devices, {
      window: () => (windowOpen ? window : undefined),
      approves,
    });
    const logs = Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]);
    return {
      devices,
      window,
      windowScope,
      pushed,
      answers,
      asked,
      logged,
      /** The tool's call, running, with every log line it and Devices write. */
      pair: Effect.forkChild(remote.pair({}).pipe(Effect.provide(logs))),
      /** The link pushed to Matter's window, once it is. */
      shown: Deferred.await(shown),
      /** The device's card, once it is up. */
      carded: Deferred.await(carded),
      /** A device opening a link, with every log line Devices writes. */
      redeem: (link: string) =>
        Effect.exit(devices.redeem(pairing(tokenOf(link))).pipe(Effect.provide(logs))),
    };
  });

it.effect(
  "with Remote access off, a step left, Funnel on or no Matter window, it shows nothing and says what to do",
  () =>
    Effect.gen(function* () {
      const cases = [
        [{ off: true }, "REMOTE_ACCESS_OFF", MATTER_TOOLS.remoteAccessSet],
        [
          { name: Effect.fail(new TailscaleMissing()) },
          "REMOTE_ACCESS_NOT_READY",
          MATTER_TOOLS.remoteAccess,
        ],
        [{ funnel: true }, "REMOTE_ACCESS_NOT_READY", MATTER_TOOLS.remoteAccess],
        [{ windowOpen: false }, "MATTER_WINDOW_CLOSED", "Pair a phone"],
      ] as const;
      for (const [given, code, names] of cases) {
        const at = yield* world(given);
        const failed = yield* Effect.flip(Fiber.join(yield* at.pair));
        expect(failed).toMatchObject({ code });
        expect(failed.agentGuidance).toContain(names);
        expect(at.pushed).toEqual([]);
      }
    }).pipe(Effect.scoped),
);

it.effect(
  "the link goes to Matter's window alone, and the tool answers the device the person let in, by name, and nothing of the link",
  () =>
    Effect.gen(function* () {
      const at = yield* world();
      const call = yield* at.pair;
      const link = yield* at.shown;
      expect(at.pushed).toHaveLength(1);
      // The sheet is the window's: Matter's windows reach no agent while it shows.
      expect(yield* at.devices.linkShown).toBe(true);
      at.answers.push(true);
      expect(Exit.isSuccess(yield* at.redeem(link))).toBe(true);
      expect(at.asked).toEqual([`iPhone, Safari ${CODE}`]);
      const answer = yield* Fiber.join(call);
      expect(answer).toEqual({ ok: true, paired: "iPhone, Safari" });
      const token = tokenOf(link);
      expect(JSON.stringify(answer)).not.toContain(token);
      expect(at.logged.join("\n")).not.toContain(token);
    }).pipe(Effect.scoped),
);

it.effect(
  "the person's no, or no answer in two minutes, is why none paired, and the device is out",
  () =>
    Effect.gen(function* () {
      for (const [answer, why] of [
        [false, "The person refused the device on Matter's card."],
        [
          "none",
          "No answer came on Matter's card within two minutes, or the device stopped waiting.",
        ],
      ] as const) {
        const at = yield* world();
        const call = yield* at.pair;
        const link = yield* at.shown;
        at.answers.push(answer);
        const redeemed = yield* Effect.forkChild(at.redeem(link));
        yield* at.carded;
        yield* TestClock.adjust("2 minutes");
        expect(Exit.isFailure(yield* Fiber.join(redeemed))).toBe(true);
        const told = yield* Fiber.join(call);
        expect(told).toEqual({ ok: true, paired: false, why });
        expect(JSON.stringify(told)).not.toContain(tokenOf(link));
      }
    }).pipe(Effect.scoped),
);

it.effect(
  "the sheet closed, or Matter's window gone, ends the link: none paired, and the link no longer works",
  () =>
    Effect.gen(function* () {
      const closed = yield* world();
      const byDone = yield* closed.pair;
      const closedLink = yield* closed.shown;
      yield* closed.devices.hideLink(closed.window);
      expect(yield* Fiber.join(byDone)).toEqual({
        ok: true,
        paired: false,
        why: "The person closed the sheet, so its code no longer works.",
      });
      closed.answers.push(true);
      expect(Exit.isFailure(yield* closed.redeem(closedLink))).toBe(true);
      expect(closed.asked).toEqual([]);

      const gone = yield* world();
      const byWindow = yield* gone.pair;
      const goneLink = yield* gone.shown;
      yield* Scope.close(gone.windowScope, Exit.void);
      expect(yield* Fiber.join(byWindow)).toMatchObject({ paired: false });
      expect(Exit.isFailure(yield* gone.redeem(goneLink))).toBe(true);

      // The call cancelled while the sheet shows: its link ends with it, and
      // every page hears a link is gone, so the sheet closes.
      const cancelled = yield* world();
      let told = 0;
      yield* cancelled.devices.linkSpent(() => void told++);
      const byCancel = yield* cancelled.pair;
      const cancelledLink = yield* cancelled.shown;
      yield* Fiber.interrupt(byCancel);
      cancelled.answers.push(true);
      expect(Exit.isFailure(yield* cancelled.redeem(cancelledLink))).toBe(true);
      expect(cancelled.asked).toEqual([]);
      expect(told).toBe(1);
    }).pipe(Effect.scoped),
);

it.effect(
  "a link made after it replaces it, and a device paired by that link settles nothing of the tool's",
  () =>
    Effect.gen(function* () {
      const at = yield* world();
      const call = yield* at.pair;
      const asked = yield* at.shown;
      const other = yield* at.devices.link("terminal", yes);
      expect(yield* Fiber.join(call)).toEqual({
        ok: true,
        paired: false,
        why: "Another pairing link took its place, or a device was unpaired, so it no longer works.",
      });
      expect(Exit.isSuccess(yield* at.redeem(other))).toBe(true);
      expect(Exit.isFailure(yield* at.redeem(asked))).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect("five minutes with no device opening it end it", () =>
  Effect.gen(function* () {
    const at = yield* world();
    const call = yield* at.pair;
    yield* at.shown;
    yield* TestClock.adjust("5 minutes");
    expect(yield* Fiber.join(call)).toEqual({
      ok: true,
      paired: false,
      why: "Its five minutes passed with no device opening it.",
    });
    expect(yield* at.devices.linkShown).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("a device that opened it in time is waited for on its card past the five minutes", () =>
  Effect.gen(function* () {
    const at = yield* world();
    const call = yield* at.pair;
    const link = yield* at.shown;
    yield* TestClock.adjust("4 minutes");
    const redeemed = yield* Effect.forkChild(at.redeem(link));
    yield* at.carded;
    yield* TestClock.adjust("1 minute");
    expect(call.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 minute");
    expect(yield* Fiber.join(call)).toMatchObject({ paired: false });
    expect(Exit.isFailure(yield* Fiber.join(redeemed))).toBe(true);
  }).pipe(Effect.scoped),
);
