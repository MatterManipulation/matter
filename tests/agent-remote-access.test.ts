import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import { afterEach, expect, test } from "vitest";
import { Devices } from "../src/door/devices.ts";
import type { Served, TailnetFailure } from "../src/door/tailnet.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import type { ConfirmationInput, ConfirmationOutcome } from "../src/sdk/confirmations.ts";
import type { DevicesReach } from "../src/sdk/devices.ts";
import { MATTER_TOOL_TITLES, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentRemoteAccess } from "../src/server/agent-remote-access.ts";
import { askOf } from "./confirmations-of.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { fakeTailscale, NAME } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const PORT = ADDRESS_PORT;
const ADDRESS = `https://${NAME}:${PORT}`;

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Matter's remote access tools as the endpoint serves them, over Devices on
 * a home of its own listening on `PORT`, through a Tailscale of the test's
 * whose name is `name`, on `platform`; the person's answers to its cards in
 * order. */
async function bench({
  name = Effect.succeed(NAME),
  refuses = false,
  funnel = false,
  taken = false,
  forward = false,
  platform = "linux" as NodeJS.Platform,
}: {
  name?: Effect.Effect<string, TailnetFailure>;
  refuses?: boolean;
  funnel?: boolean;
  taken?: Served["taken"];
  /** The switch kept on, so Matter turns the forward on as it starts. */
  forward?: boolean;
  platform?: NodeJS.Platform;
} = {}) {
  const home = await tempFolder("agent-remote-access");
  const turns: DevicesReach[] = [];
  const runtime = ManagedRuntime.make(
    Layer.effectDiscard(
      Devices.use((devices) =>
        Effect.all([
          devices.listening({ address: PORT, door: PORT, ...(forward ? { forward: true } : {}) }),
          devices.turned((reach) => void turns.push(reach)),
          devices.forward,
        ]),
      ),
    ).pipe(
      Layer.provideMerge(Devices.layerWith(fakeTailscale(name, { refuses, funnel, taken }))),
      Layer.provide(HomeFiles.layer),
      Layer.provide(Home.layerTest(home)),
    ),
  );
  cleanups.push(() => runtime.dispose());
  const devices = await runtime.runPromise(Devices);
  // No Matter window: the pairing tool says so (its sheet: agent-pairing.test.ts).
  const remote = agentRemoteAccess(devices, { window: () => undefined, approves: yes }, platform);
  const answers: ConfirmationOutcome[] = [];
  const cards: ConfirmationInput[] = [];
  const set = askOf(remote.set, (input) => {
    cards.push(input);
    return {
      waiting: true,
      outcome: Promise.resolve(answers.shift() ?? { decision: "timeout" }),
    };
  });
  const tools = testTools(home, {
    main: {
      remoteAccess: {
        read: () => Effect.runPromise(remote.read),
        set: (on, signal, turnsOf, asker) => set(on, signal, turnsOf, asker),
        pair: (_input, _signal, turnsOf) =>
          Effect.runPromise(remote.pair(turnsOf ? { turns: turnsOf } : {})),
      },
    },
  });
  cleanups.push(() => tools.dispose());
  const json = async (tool: string, input: unknown) =>
    JSON.parse(
      ((await tools.call(tool, input, agentRequest(MATTER_AGENT))).content[0] as { text: string })
        .text,
    ) as Record<string, unknown>;
  return {
    home,
    answers,
    cards,
    turns,
    reach: () => runtime.runPromise(devices.reach),
    run: <A>(effect: Effect.Effect<A, unknown, Devices>) => runtime.runPromise(effect),
    read: () => json(MATTER_TOOLS.remoteAccess, {}),
    /** A turn, answered with a task when it waits for the person: then what
     * the agent hears once it ends. */
    async set(on: boolean) {
      const answer = await json(MATTER_TOOLS.remoteAccessSet, { on });
      if (typeof answer.task !== "string") return answer;
      await tools.tasks.ended(answer.task);
      return JSON.parse(
        (tools.tasks.status(answer.task, MATTER_AGENT).content[0] as { text: string }).text,
      ) as Record<string, unknown>;
    },
  };
}

test("the person's yes on Matter's card turns it on, and off, and every page hears the turn", async () => {
  const world = await bench();
  world.answers.push({ decision: "confirmed" });
  expect(await world.set(true)).toMatchObject({ on: true, address: ADDRESS });
  expect(world.cards[0]).toEqual({
    title: "Open Matter to your devices?",
    summary: `Matter becomes reachable on your Tailscale network at ${ADDRESS}. A device still has to be paired to get in, and devices paired before can open Matter again.`,
    rows: [],
    confirmLabel: "Turn on",
  });
  expect(world.turns).toMatchObject([{ kind: "address", address: ADDRESS }]);
  // Kept as the switch's choice, whoever turned it: Matter's next start opens it.
  expect(JSON.parse(await readFile(join(world.home, "door.json"), "utf8"))).toMatchObject({
    forward: true,
  });

  world.answers.push({ decision: "confirmed" });
  expect(await world.set(false)).toMatchObject({ on: false });
  expect(world.cards[1]).toEqual({
    title: "Stop opening Matter to your devices?",
    summary:
      "Matter stops being reachable on your Tailscale network, and every device open on it now is let out. Paired devices stay paired and come back when it is on again; remove one in Settings → Connections.",
    rows: [],
    confirmLabel: "Turn off",
  });
  expect(await world.reach()).toMatchObject({ kind: "command" });
  expect(JSON.parse(await readFile(join(world.home, "door.json"), "utf8"))).not.toHaveProperty(
    "forward",
  );
});

test("already as asked asks nobody; the person's no changes nothing and says so", async () => {
  const world = await bench();
  expect(await world.set(false)).toMatchObject({ on: false });
  expect(world.cards).toEqual([]);

  world.answers.push({ decision: "cancelled" });
  expect(await world.set(true)).toMatchObject({
    ok: false,
    code: "DECLINED",
    message: "The person declined opening Matter to their devices.",
  });
  expect(world.cards).toHaveLength(1);
  expect(await world.reach()).toMatchObject({ kind: "command" });
  expect(world.turns).toEqual([]);
});

test("a Tailscale that changed while the person decided is turned nowhere: the yes was to the address on the card", async () => {
  // The name as the card reads it, then another: an account or a network switched.
  let reads = 0;
  const world = await bench({
    name: Effect.sync(() => (reads++ === 0 ? NAME : "other.example.ts.net")),
  });
  world.answers.push({ decision: "confirmed" });
  expect(await world.set(true)).toEqual({
    ok: false,
    code: "REMOTE_ACCESS_CHANGED",
    message: "Tailscale changed while the person decided, so nothing was turned.",
    guidance: "Read it again with matter_remote_access, then ask again.",
  });
  expect(world.cards).toHaveLength(1);
  expect(world.turns).toEqual([]);
});

test("Funnel on for Matter's address is neither on nor off: its words and the command the person runs, and a turn asks nobody and turns nothing", async () => {
  const off = `tailscale funnel --https=${PORT} off`;
  for (const [platform, next] of [
    [
      "linux",
      `The person runs \`sudo ${off}\` once in a terminal on this computer, typing their password there. Never ask for their password here. Nothing pairs until Funnel is off. Then call again.`,
    ],
    [
      "darwin",
      `The person runs \`${off}\` in a terminal on this computer. Nothing pairs until Funnel is off. Then call again.`,
    ],
  ] as const) {
    const world = await bench({ funnel: true, platform });
    const read = {
      kind: "funnel",
      funnel: true,
      says: "Matter's address is open to the internet through Tailscale Funnel.",
      next,
    };
    expect(await world.read()).toEqual({ ...read, devices: [] });
    for (const on of [true, false]) expect(await world.set(on)).toEqual(read);
    expect(world.cards).toEqual([]);
    expect(world.turns).toEqual([]);
  }
});

test("taken and unknown Serve configurations report their structured kind beside their words", async () => {
  const unknown = await bench({ taken: "unknown" });
  expect(await unknown.read()).toMatchObject({ kind: "unknown", on: false });
  expect(await unknown.set(true)).toMatchObject({ kind: "unknown", on: false });

  const otherProgram = createServer((_request, response) => {
    response.writeHead(200);
    response.end("other");
  });
  await new Promise<void>((resolve) => otherProgram.listen(0, "127.0.0.1", () => resolve()));
  cleanups.push(() => new Promise<void>((resolve) => otherProgram.close(() => resolve())));
  const otherPort = (otherProgram.address() as AddressInfo).port;
  const taken = await bench({ taken: { port: otherPort } });
  expect(await taken.read()).toMatchObject({ kind: "taken", on: false });
  expect(await taken.set(true)).toMatchObject({ kind: "taken", on: false });
});

test("remote access and HTML preview tool titles describe what they do", () => {
  expect(MATTER_TOOL_TITLES[MATTER_TOOLS.remoteAccess]).toBe("Check Remote access");
  expect(MATTER_TOOL_TITLES[MATTER_TOOLS.htmlPreview]).toBe("Preview a page");
});

test("the read lists each paired device by its name, the day it last opened Matter or paired, and whether it is open now, with no ID", async () => {
  const world = await bench();
  const day = (at: Date) =>
    `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
  const { phone, mac } = await world.run(
    Effect.gen(function* () {
      const devices = yield* Devices;
      const pair = (name: string) =>
        Effect.flatMap(devices.link("terminal", yes), (link) =>
          devices.redeem({
            token: new URL(link).hash.slice(1),
            origin: ADDRESS,
            name,
            code: CODE,
          }),
        );
      const phone = (yield* pair("iPhone, Safari")).device;
      const mac = (yield* pair("Mac, Firefox")).device;
      yield* devices.rename(phone.id, "Ada's phone");
      // A page of the Mac stays open: its scope is never closed.
      yield* Scope.provide(devices.opened(mac.id), yield* Scope.make());
      return { phone, mac };
    }),
  );
  const read = await world.read();
  expect(read.devices).toEqual([
    { name: "Ada's phone", lastUsed: day(new Date(phone.paired)) },
    { name: "Mac, Firefox", lastUsed: day(new Date()), connected: true },
  ]);
  expect(JSON.stringify(read)).not.toContain(phone.id);
  expect(JSON.stringify(read)).not.toContain(mac.id);
});
