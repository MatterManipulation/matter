// Another computer's socket given up by the page, over a real door at
// 127.0.0.1: at the probe's verdict its bridge is retired at once, before any
// close comes. A request under way then fails as one whose outcome is unknown
// (`COMPUTER_DIDNT_ANSWER`), one asked after as surely not sent
// (`COMPUTER_AWAY`), and the page keeps the connection, away, on the bridges
// it had.
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import type { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { deviceOf, type ReachingDevice } from "../src/renderer/bridges.ts";
import {
  PROBE_LIMIT_MS,
  TAILNET_PACE_MS,
  TAILNET_PROBE_LIMIT_MS,
} from "../src/renderer/come-back.ts";
import type { Connection } from "../src/renderer/connections.ts";
import {
  HIDDEN_RETRY_CAP_MS,
  NETWORK_TRY_GAP_MS,
  RECONNECTING_FOR_MS,
  type ReachLife,
  reach,
  STEADY_MS,
  WAKE_ASK_AGAIN_MS,
  WAKE_SETTLE_MS,
  WAKE_SILENT_MS,
} from "../src/renderer/reach.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { resolvesToLoopback } from "./loopback-name.ts";
import { served } from "./served-door.ts";

const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "desktop" as const,
};

test("a socket given up at the probe's verdict fails what is under way as unknown and refuses what comes after at once, its close never needed", async () => {
  const door = makeDoor<Connections>(() => {});
  door.read("matter.computer", Effect.succeed(STUDIO));
  door.answer("matter.presence", () => Effect.void);
  door.answer("matterAgent.act", () => Effect.never);
  const studio = await served(door);
  onTestFinished(studio.close);
  const own = deviceOf(desktopBridge(), undefined);
  if (own.computers.kind !== "link") throw new Error("Not Matter's window");
  /** What the page told its server of each socket it gave up. */
  const lost: unknown[][] = [];
  const device: ReachingDevice = {
    ...own,
    computers: {
      ...own.computers,
      ticket: async () => {
        const given = studio.start();
        if (given.kind !== "app") throw new Error("Not an app's start");
        return { door: given.door, ticket: given.ticket };
      },
      lost: async (...said) => void lost.push(said),
    },
  };
  // A probe's limit that runs out only when the test says so.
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
  const told: Connection[] = [];
  const { stop } = reach(
    { ...STUDIO, origin: "https://studio.example.ts.net:4000" },
    device,
    "this-build",
    { state: () => {}, connection: (now) => now && told.push(now), trying: () => {} },
    life,
  );
  onTestFinished(stop);
  while (told.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  const [live] = told;
  const agent = live?.agent;
  if (!agent) throw new Error("The Studio's connection has no agents");
  const underWay = agent.act({ kind: "matter" }, { op: "answer", approval: "a", option: "o" });
  // The probe runs out: the socket is given up now, its close not awaited.
  probes.at(-1)?.();
  await expect(underWay).rejects.toMatchObject({ code: "COMPUTER_DIDNT_ANSWER" });
  // Its server is told, for its log: why, and that one request was under way.
  expect(lost).toEqual([[STUDIO.id, "unanswered", 1]]);
  await expect(
    agent.act({ kind: "matter" }, { op: "answer", approval: "b", option: "o" }),
  ).rejects.toMatchObject({
    code: "COMPUTER_AWAY",
    message: "studio isn't reachable.",
  });
  // The page keeps the connection, away, on the same bridges.
  expect(told.at(-1)?.state).toEqual({ kind: "away" });
  expect(told.at(-1)?.agent).toBe(agent);
});

test("a computer quitting says so before its quarks stop: the page's try again at once is refused, so it never draws that computer's quarks stopping", async () => {
  const door = makeDoor<Connections>(() => {});
  door.read("matter.computer", Effect.succeed(STUDIO));
  door.answer("matter.presence", () => Effect.void);
  const studio = await served(door);
  onTestFinished(studio.close);
  const own = deviceOf(desktopBridge(), undefined);
  if (own.computers.kind === "none") throw new Error("This device reaches no computer");
  let tickets = 0;
  const device: ReachingDevice = {
    ...own,
    computers: {
      ...own.computers,
      // Its door still gives tickets while the rest of it stops: twice here.
      ticket: async () => {
        tickets += 1;
        if (tickets > 2) return new Promise<never>(() => {});
        const given = studio.start();
        if (given.kind !== "app") throw new Error("Not an app's start");
        return { door: given.door, ticket: given.ticket };
      },
    },
  };
  // Every wait but the probe's limit ends at once: the try again comes now.
  const life: ReachLife = {
    after: (ms, then) => {
      if (ms === PROBE_LIMIT_MS) return () => {};
      const timer = setTimeout(then, 0);
      return () => clearTimeout(timer);
    },
    shows: () => true,
    focused: () => true,
    onPresence: () => () => {},
    onNetwork: () => () => {},
    random: () => 0,
  };
  const told: string[] = [];
  const { stop } = reach(
    { ...STUDIO, origin: "https://studio.example.ts.net:4000" },
    device,
    "this-build",
    {
      state: () => {},
      connection: (now) => void told.push(now ? now.state.kind : "none"),
      trying: () => {},
    },
    life,
  );
  onTestFinished(stop);
  while (told.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(told).toEqual(["live"]);
  // The Studio quits: its pages close first, and its door stays up meanwhile.
  await studio.closePages();
  while (tickets < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(told).toEqual(["live", "away"]);
});

/** The Studio over the person's Tailscale network, answering `answers` checks
 * and then none, reached by a page whose waits run out only when the test
 * says so and whose network changes as the test says. */
async function overTailscale(
  answers: number,
  shows = true,
  ticketsGiven = Infinity,
  asleep = () => new Promise<never>(() => {}),
) {
  const door = makeDoor<Connections>(() => {});
  door.read("matter.computer", Effect.succeed(STUDIO));
  let probed = 0;
  door.answer("matter.presence", () =>
    Effect.suspend(() => {
      probed += 1;
      return probed <= answers ? Effect.void : Effect.never;
    }),
  );
  door.answer("matterAgent.conversation.snapshot", () => Effect.never);
  const studio = await served(door);
  onTestFinished(studio.close);
  const name = "studio.example.ts.net";
  resolvesToLoopback(name);
  const own = deviceOf(desktopBridge(), undefined);
  if (own.computers.kind !== "link") throw new Error("Not Matter's window");
  const device: ReachingDevice = {
    ...own,
    computers: {
      ...own.computers,
      ticket: async () => {
        tickets += 1;
        // Past what it gives, asleep: neither an answer nor a refusal comes.
        if (tickets > ticketsGiven) return asleep();
        const given = studio.start();
        if (given.kind !== "app") throw new Error("Not an app's start");
        return { door: given.door.replace("127.0.0.1", name), ticket: given.ticket };
      },
    },
  };
  let tickets = 0;
  const waits = new Set<{ ms: number; then: () => void }>();
  const network = new Set<() => void>();
  const presence = new Set<() => void>();
  let connected: Connection | undefined;
  const life: ReachLife = {
    after: (ms, then) => {
      const wait = { ms, then };
      waits.add(wait);
      return () => void waits.delete(wait);
    },
    shows: () => shows,
    focused: () => shows,
    onPresence: (heard) => {
      presence.add(heard);
      return () => void presence.delete(heard);
    },
    onNetwork: (heard) => {
      network.add(heard);
      return () => void network.delete(heard);
    },
    random: () => 0,
  };
  /** Ends the wait of `ms` now, as its time had come. */
  const runOut = (ms: number) => {
    const [wait] = [...waits].filter((each) => each.ms === ms);
    if (!wait) throw new Error(`Nothing waits ${ms} ms`);
    waits.delete(wait);
    wait.then();
  };
  const told: string[] = [];
  const states: string[] = [];
  const { stop } = reach(
    { ...STUDIO, origin: `https://${name}:4000` },
    device,
    "this-build",
    {
      state: (now) => void states.push(now.kind),
      connection: (now) => {
        connected = now ?? undefined;
        told.push(now ? now.state.kind : "none");
      },
      trying: () => {},
    },
    life,
  );
  onTestFinished(stop);
  const checked = async (times: number) => {
    while (probed < times) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  /** Until the check answered waits its pace for the next. */
  const paced = async (pace = TAILNET_PACE_MS) => {
    while (![...waits].some(({ ms }) => ms === pace))
      await new Promise((resolve) => setTimeout(resolve, 5));
  };
  return {
    told,
    states,
    waits,
    checked,
    paced,
    runOut,
    probed: () => probed,
    tickets: () => tickets,
    /** Something the Studio sends, which its socket brings. */
    sends: () => studio.connections.everyone("matter.onComputer", STUDIO),
    /** A request the Studio takes and never answers, its frame on its way. */
    reads: () =>
      void connected?.agent?.conversation.snapshot({ kind: "matter" }).catch(() => undefined),
    networkChanged: () => {
      for (const heard of [...network]) heard();
    },
    /** The page shows, or hides, as the person sees it. */
    show: (now: boolean) => {
      shows = now;
      for (const heard of [...presence]) heard();
    },
  };
}

test("over the person's Tailscale network the page checks every five seconds, and one check out with nothing arriving for fifteen seconds gives the socket up", async () => {
  const studio = await overTailscale(1);
  await studio.checked(1);
  await studio.paced();
  expect(studio.told).toEqual(["live"]);
  studio.runOut(TAILNET_PACE_MS);
  await studio.checked(2);
  expect(studio.told).toEqual(["live"]);
  studio.runOut(TAILNET_PROBE_LIMIT_MS);
  expect(studio.told).toEqual(["live", "away"]);
});

test("a change of the network checks at once, its pace not waited for; another within ten seconds waits for their end", async () => {
  const studio = await overTailscale(1);
  await studio.checked(1);
  await studio.paced();
  studio.networkChanged();
  await studio.checked(2);
  // Flapping: nothing more now, one check at the floor's end.
  studio.networkChanged();
  studio.networkChanged();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(studio.probed()).toBe(2);
  studio.runOut(NETWORK_TRY_GAP_MS);
  await studio.checked(3);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(studio.probed()).toBe(3);
});

test("hidden, the page keeps checking, every twenty seconds, and a check out with nothing arriving still gives the socket up", async () => {
  const studio = await overTailscale(1, false);
  await studio.checked(1);
  await studio.paced(HIDDEN_RETRY_CAP_MS);
  studio.runOut(HIDDEN_RETRY_CAP_MS);
  await studio.checked(2);
  studio.runOut(TAILNET_PROBE_LIMIT_MS);
  expect(studio.told).toEqual(["live", "away"]);
});

test("a computer it was connected to reads as reconnecting for thirty seconds after its socket is lost, its tries saying nothing new, then as not reachable", async () => {
  const studio = await overTailscale(1, true, 1);
  await studio.checked(1);
  await studio.paced();
  studio.runOut(TAILNET_PACE_MS);
  await studio.checked(2);
  studio.runOut(TAILNET_PROBE_LIMIT_MS);
  expect(studio.told).toEqual(["live", "away"]);
  expect(studio.states.at(-1)).toBe("reconnecting");
  expect(studio.states).not.toContain("unreachable");
  studio.runOut(RECONNECTING_FOR_MS);
  expect(studio.states.at(-1)).toBe("unreachable");
});

test("a socket that closed with a request under way tells the page's server so, as one given up does", async () => {
  const door = makeDoor<Connections>(() => {});
  door.read("matter.computer", Effect.succeed(STUDIO));
  door.answer("matter.presence", () => Effect.void);
  door.answer("matterAgent.act", () => Effect.never);
  const studio = await served(door);
  onTestFinished(studio.close);
  const own = deviceOf(desktopBridge(), undefined);
  if (own.computers.kind !== "link") throw new Error("Not Matter's window");
  const lost: unknown[][] = [];
  const device: ReachingDevice = {
    ...own,
    computers: {
      ...own.computers,
      ticket: async () => {
        // Once: the next try waits, so nothing after the close is said.
        if (lost.length > 0) return new Promise<never>(() => {});
        const given = studio.start();
        if (given.kind !== "app") throw new Error("Not an app's start");
        return { door: given.door, ticket: given.ticket };
      },
      lost: async (...said) => void lost.push(said),
    },
  };
  const life: ReachLife = {
    after: () => () => {},
    shows: () => true,
    focused: () => true,
    onPresence: () => () => {},
    onNetwork: () => () => {},
    random: () => 0,
  };
  const told: Connection[] = [];
  const { stop } = reach(
    { ...STUDIO, origin: "https://studio.example.ts.net:4000" },
    device,
    "this-build",
    { state: () => {}, connection: (now) => now && told.push(now), trying: () => {} },
    life,
  );
  onTestFinished(stop);
  while (told.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  const agent = told[0]?.agent;
  if (!agent) throw new Error("The Studio's connection has no agents");
  const underWay = agent.act({ kind: "matter" }, { op: "answer", approval: "a", option: "o" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The Studio closes its pages, as it does quitting: the socket closes under the request.
  await studio.closePages();
  await expect(underWay).rejects.toMatchObject({ code: "COMPUTER_DIDNT_ANSWER" });
  while (lost.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(lost).toEqual([[STUDIO.id, "closed", 1]]);
});

test("on a retired connection, every call says the computer isn't reachable without claiming nothing was sent", async () => {
  const door = makeDoor<Connections>(() => {});
  door.read("matter.computer", Effect.succeed(STUDIO));
  door.answer("matter.presence", () => Effect.void);
  door.answer("matterAgent.act", () => Effect.never);
  const studio = await served(door);
  onTestFinished(studio.close);
  const own = deviceOf(desktopBridge(), undefined);
  if (own.computers.kind !== "link") throw new Error("Not Matter's window");
  const device: ReachingDevice = {
    ...own,
    computers: {
      ...own.computers,
      ticket: async () => {
        const given = studio.start();
        if (given.kind !== "app") throw new Error("Not an app's start");
        return { door: given.door, ticket: given.ticket };
      },
    },
  };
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
  const told: Connection[] = [];
  const { stop } = reach(
    { ...STUDIO, origin: "https://studio.example.ts.net:4000" },
    device,
    "this-build",
    { state: () => {}, connection: (now) => now && told.push(now), trying: () => {} },
    life,
  );
  onTestFinished(stop);
  while (told.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  const [live] = told;
  probes.at(-1)?.();
  await expect(live?.matter.state()).rejects.toMatchObject({
    code: "COMPUTER_AWAY",
    message: "studio isn't reachable.",
    guidance: "Try again once studio is back.",
    detail: { notNow: true },
  });
  await expect(
    live?.agent?.act({ kind: "matter" }, { op: "answer", approval: "a", option: "o" }),
  ).rejects.toMatchObject({
    code: "COMPUTER_AWAY",
    message: "studio isn't reachable.",
    guidance: "Try again once studio is back.",
    detail: { notNow: true },
  });
});

test("a computer whose connections end before they stayed up thirty seconds is tried ever later; one that stayed up starts the ladder again", async () => {
  const studio = await overTailscale(0);
  /** The wait before the next try, once this connection is given up. */
  const lost = async (connects: number) => {
    await studio.checked(connects);
    studio.runOut(TAILNET_PROBE_LIMIT_MS);
    const [wait] = [...studio.waits].filter(({ ms }) => ms <= 5_000 && ms !== TAILNET_PACE_MS);
    return wait?.ms;
  };
  const waits: (number | undefined)[] = [];
  for (let connects = 1; connects <= 4; connects++) {
    const wait = await lost(connects);
    waits.push(wait);
    studio.runOut(wait ?? 0);
  }
  // Each at half its ceiling, with no jitter.
  expect(waits).toEqual([500, 1_000, 2_000, 2_500]);
  // The fifth stays up its time: the next loss is the first again.
  await studio.checked(5);
  studio.runOut(STEADY_MS);
  expect(await lost(5)).toBe(500);
});

const soon = () => new Promise((resolve) => setTimeout(resolve, 50));
/** Until something waits `ms`. */
const waitsFor = async (studio: Awaited<ReturnType<typeof overTailscale>>, ms: number) => {
  while (![...studio.waits].some((each) => each.ms === ms))
    await new Promise((resolve) => setTimeout(resolve, 5));
};
/** Until the first check's answer came, so no frame of it comes later. */
const answered = async (studio: Awaited<ReturnType<typeof overTailscale>>) => {
  while ([...studio.waits].some(({ ms }) => ms === TAILNET_PROBE_LIMIT_MS))
    await new Promise((resolve) => setTimeout(resolve, 5));
};

test.each([
  [
    "the network changes",
    (studio: Awaited<ReturnType<typeof overTailscale>>) => studio.networkChanged(),
  ],
  [
    "the page shows again",
    (studio: Awaited<ReturnType<typeof overTailscale>>) => {
      studio.show(false);
      studio.show(true);
    },
  ],
])(
  "as %s, a socket silent while its computer answers is replaced at once, its long wait not waited for",
  async (_what, wake) => {
    const studio = await overTailscale(1);
    await studio.checked(1);
    await answered(studio);
    wake(studio);
    expect(studio.tickets()).toBe(1);
    studio.runOut(WAKE_SETTLE_MS);
    expect(studio.tickets()).toBe(2);
    await soon();
    expect(studio.told).toEqual(["live"]);
    studio.runOut(WAKE_SILENT_MS - WAKE_SETTLE_MS);
    expect(studio.told).toEqual(["live", "away"]);
    // Tried again at once, with no wait ending.
    while (studio.told.length < 3) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(studio.told).toEqual(["live", "away", "live"]);
  },
);

test("woken, a socket whose check is answered before the moment for what queued is kept, and judged no more", async () => {
  const studio = await overTailscale(2);
  await studio.checked(1);
  await answered(studio);
  studio.networkChanged();
  await studio.checked(2);
  await soon();
  expect([...studio.waits].some(({ ms }) => ms === WAKE_SETTLE_MS)).toBe(false);
  expect(studio.tickets()).toBe(1);
});

test("woken, a socket that brings anything, however late its check's answer, is kept", async () => {
  const studio = await overTailscale(1);
  await studio.checked(1);
  await answered(studio);
  studio.networkChanged();
  studio.runOut(WAKE_SETTLE_MS);
  studio.sends();
  await soon();
  expect([...studio.waits].some(({ ms }) => ms === WAKE_SILENT_MS - WAKE_SETTLE_MS)).toBe(false);
  expect(studio.told).not.toContain("away");
});

test("woken, a computer that doesn't answer is asked again each second, and its socket given up by its long wait alone", async () => {
  const studio = await overTailscale(1, true, 1, () => Promise.reject(new Error("Not reachable")));
  await studio.checked(1);
  await answered(studio);
  studio.networkChanged();
  studio.runOut(WAKE_SETTLE_MS);
  studio.runOut(WAKE_SILENT_MS - WAKE_SETTLE_MS);
  await waitsFor(studio, WAKE_ASK_AGAIN_MS);
  studio.runOut(WAKE_ASK_AGAIN_MS);
  await waitsFor(studio, WAKE_ASK_AGAIN_MS);
  expect(studio.tickets()).toBe(3);
  expect(studio.told).toEqual(["live"]);
  studio.runOut(TAILNET_PROBE_LIMIT_MS);
  expect(studio.told).toEqual(["live", "away"]);
});

test("woken while a request is on its way, whose one large frame says nothing until it is whole, the socket keeps its long wait", async () => {
  const studio = await overTailscale(1);
  await studio.checked(1);
  await answered(studio);
  studio.reads();
  studio.networkChanged();
  studio.runOut(WAKE_SETTLE_MS);
  await soon();
  studio.runOut(WAKE_SILENT_MS - WAKE_SETTLE_MS);
  expect(studio.told).toEqual(["live"]);
  studio.runOut(TAILNET_PROBE_LIMIT_MS);
  expect(studio.told).toEqual(["live", "away"]);
});

test("a page hidden, or only losing the focus, checks and judges nothing early", async () => {
  const studio = await overTailscale(1);
  await studio.checked(1);
  await answered(studio);
  studio.show(true);
  await studio.checked(2);
  studio.show(false);
  await studio.checked(3);
  expect([...studio.waits].some(({ ms }) => ms === WAKE_SETTLE_MS)).toBe(false);
});
