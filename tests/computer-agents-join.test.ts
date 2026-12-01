import { watch } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, onTestFinished, test } from "vitest";
import { COMPUTER_HELPERS_PATH, COMPUTER_TOOL_PATH } from "../src/contract/computer-agents.ts";
import { saysNotPaired } from "../src/contract/computer-paths.ts";
import { Connections } from "../src/door/connections.ts";
import { Devices } from "../src/door/devices.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { startHome } from "../src/home/home-format.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Agent } from "../src/server/agent.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { fixture } from "./fixture.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

const MAC = { id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" };
const TREE = "a".repeat(32);

/** Answers once `file` holds `times` lines with `fragment` in them, as it is written: no polling. */
const holding = (file: string, fragment: string, times = 1) =>
  new Promise<void>((resolved) => {
    const holds = () =>
      readFile(file, "utf8").then(
        (text) => text.split("\n").filter((line) => line.includes(fragment)).length >= times,
        () => false,
      );
    const watcher = watch(dirname(file), () => {
      void holds().then((yes) => {
        if (yes) {
          watcher.close();
          resolved();
        }
      });
    });
    void holds().then((yes) => {
      if (yes) {
        watcher.close();
        resolved();
      }
    });
  });

/** One POST of the door at `port` as a paired device asks it, with its cookie and origin. */
const posted = (
  port: number,
  path: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal,
) =>
  new Promise<{ status: number; body: string; notPaired: boolean }>((answered, failed) => {
    const asked = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        ...(signal ? { signal } : {}),
      },
      (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => parts.push(part));
        response.on("end", () =>
          answered({
            status: response.statusCode ?? 0,
            body: Buffer.concat(parts).toString(),
            notPaired: saysNotPaired(response.headers),
          }),
        );
      },
    );
    asked.on("error", failed);
    asked.end(body);
  });

// tailscaleIn writes a #!/bin/sh stand-in; tailnet.ts looks for tailscale.exe on Windows.
test.skipIf(process.platform === "win32")(
  "C2: another computer starts a helper through the door, reads its end by the follow, asks the start twice, and Unpair ends it all with a 404",
  async () => {
    const home = await tempFolder("computer-agents-mac");
    startHome(home);
    await tailscaleIn(home);
    await writeFile(join(home, "computer.json"), JSON.stringify(MAC));
    const told = join(home, "agent.log");
    process.env.FAKE_AGENT_LOG = told;
    onTestFinished(() => {
      delete process.env.FAKE_AGENT_LOG;
    });
    const { server } = await owners(home, { agent: resolve("tests/fixtures/fake-agent.mjs") });
    const runtime = ManagedRuntime.make(server);
    onTestFinished(() => runtime.dispose());
    const { port } = await runtime.runPromise(Effect.service(WindowDoor));
    await runtime.runPromise(Agent.use((agent) => agent.request({ type: "open" })));
    // The asking computer, paired here as a device is.
    const origin = `https://computer.example.ts.net:${ADDRESS_PORT}`;
    const paired = await runtime.runPromise(
      Effect.gen(function* () {
        const devices = yield* Devices;
        yield* devices.listening({ address: ADDRESS_PORT, door: port });
        // Remote access on: a device comes in only while it is.
        yield* devices.serve(true);
        const link = new URL(yield* devices.link("terminal", () => Effect.succeed(true)));
        return yield* devices.redeem({
          token: link.hash.slice(1),
          origin,
          name: "Matter on studio",
          code: CODE,
        });
      }),
    );
    const asDevice = { cookie: `${sessionCookieName(ADDRESS_PORT)}=${paired.token}`, origin };
    const bound = { access: "own", run: 1, at: 1 };
    const origin1 = { conversation: { kind: "matter" }, call: "call-1", helper: TREE, bound };
    const start = JSON.stringify({
      build: __MATTER_BUILD__,
      tool: "matter_subagent_start",
      input: { description: "Fix the build", prompt: "Fix it", engine: "codex" },
      origin: origin1,
    });
    const first = await posted(port, COMPUTER_TOOL_PATH, asDevice, start);
    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({
      content: [{ type: "text", text: `Started ${TREE}` }],
    });
    // Its answer never reached the asker: asked again, the same.
    expect((await posted(port, COMPUTER_TOOL_PATH, asDevice, start)).body).toBe(first.body);
    const follow = (taken?: string, seen?: string) =>
      JSON.stringify({
        build: __MATTER_BUILD__,
        helpers: [
          {
            helper: TREE,
            bound,
            stop: false,
            ...(taken ? { taken } : {}),
            ...(seen ? { seen } : {}),
          },
        ],
        waitMs: 0,
      });
    const ended = await posted(port, COMPUTER_HELPERS_PATH, asDevice, follow());
    expect(ended.status).toBe(200);
    const said = JSON.parse(ended.body).helpers[0];
    expect(said.told[0]).toMatchObject({ id: "e1", kind: "ended" });
    // Unpaired while it holds a follow open: the follow answers 404, and the
    // agent process is told to close every tree that device started.
    const held = posted(
      port,
      COMPUTER_HELPERS_PATH,
      asDevice,
      JSON.stringify({ ...JSON.parse(follow("e1", said.standing.id)), waitMs: 50_000 }),
    );
    // Held here: its read of what differs has reached the agent process.
    await holding(told, `"request":{"kind":"changes"`, 2);
    await runtime.runPromise(Devices.use((devices) => devices.unpair(paired.device.id)));
    // Matter's own word that it is unpaired, never a bare 404 read as away.
    expect(await held).toMatchObject({ status: 404, notPaired: true });
    await holding(told, `"request":{"kind":"close-device","device":"${paired.device.id}"}`);
    expect(await posted(port, COMPUTER_TOOL_PATH, asDevice, start)).toMatchObject({
      status: 404,
      notPaired: true,
    });
  },
);

/** The Mac with the fixture quark whose operation asks the person "Ship
 * it?", its door, this computer paired there as a device, and its cards. */
async function macWithQuark(id = "asks", operationMember = "ship") {
  const root = await tempFolder("computer-agents-quark");
  const { home } = await fixture(root, { id, title: "Asks", thisRuntime: true, operationMember });
  await tailscaleIn(home);
  await writeFile(join(home, "computer.json"), JSON.stringify(MAC));
  const { server } = await owners(home, { agent: resolve("tests/fixtures/fake-agent.mjs") });
  const runtime = ManagedRuntime.make(server);
  onTestFinished(() => runtime.dispose());
  const { port } = await runtime.runPromise(Effect.service(WindowDoor));
  await runtime.runPromise(
    QuarkStates.use((states) =>
      SubscriptionRef.changes(states.state).pipe(
        Stream.filter(
          (state) =>
            state.hostStatus === "ready" &&
            state.quarks.length > 0 &&
            state.quarks.every((quark) => quark.status === "ready"),
        ),
        Stream.runHead,
      ),
    ),
  );
  const origin = `https://computer.example.ts.net:${ADDRESS_PORT}`;
  const paired = await runtime.runPromise(
    Effect.gen(function* () {
      const devices = yield* Devices;
      yield* devices.listening({ address: ADDRESS_PORT, door: port });
      yield* devices.serve(true);
      const link = new URL(yield* devices.link("terminal", () => Effect.succeed(true)));
      return yield* devices.redeem({
        token: link.hash.slice(1),
        origin,
        name: "Matter on studio",
        code: CODE,
      });
    }),
  );
  const asDevice = { cookie: `${sessionCookieName(ADDRESS_PORT)}=${paired.token}`, origin };
  /** One tool's call through the door, as that computer asks it. */
  const asked = (
    tool: string,
    input: unknown,
    more: Record<string, unknown> = {},
    signal?: AbortSignal,
  ) =>
    posted(
      port,
      COMPUTER_TOOL_PATH,
      asDevice,
      JSON.stringify({ build: __MATTER_BUILD__, tool, input, ...more }),
      signal,
    );
  /** Answers once the fixture's operation runs `waiting` calls and has seen
   * `cancellations` end interrupted, as the window asks its workspace. */
  const calls = (waiting: number, cancellations: number) =>
    runtime.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const [quark] = (yield* SubscriptionRef.get((yield* QuarkStates).state)).quarks;
          if (!quark) return yield* Effect.die(new Error("The fixture runs"));
          const connection = yield* (yield* Connections).open("window", testSides().sides);
          const { door } = yield* WindowDoor;
          return yield* door.dispatch(connection, "matter.call", [
            quark.manifest.id,
            {
              run: quark.run,
              service: `${quark.manifest.id}.workspace`,
              member: "awaitCalls",
              input: { waiting, cancellations },
            },
          ]);
        }),
      ),
    );
  /** The cards waiting, once there are `count`. */
  const cards = (count: number) =>
    runtime.runPromise(
      Confirmations.use((confirmations) =>
        confirmations.changes.pipe(
          Stream.filter((waiting) => waiting.length === count),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        ),
      ),
    );
  const answer = (id: string, decision: "confirmed" | "cancelled") =>
    runtime.runPromise(ConfirmationAnswers.use((answers) => answers.resolve({ id, decision })));
  const unpair = () =>
    runtime.runPromise(Devices.use((devices) => devices.unpair(paired.device.id)));
  return { asked, cards, answer, unpair, calls };
}

/** The task a call through the door went on as, from its answer. */
const taskOf = (body: string) =>
  (JSON.parse(body) as { task?: { id: string; status: string } }).task;
const textOf = (body: string) =>
  (JSON.parse(body) as { content: { text: string }[] }).content.map((part) => part.text).join("");

test.skipIf(process.platform === "win32")(
  "another computer's agent lists this computer's quarks, reads an operation and calls one through the door; one that asks the person goes on as that computer's task, its card here, and its end is read held",
  async () => {
    const mac = await macWithQuark();
    const listed = await mac.asked("matter_quarks", {});
    expect(listed.status).toBe(200);
    expect(JSON.parse(textOf(listed.body)).quarks).toMatchObject([{ id: "asks", status: "ready" }]);
    const operations = await mac.asked("matter_quark_operations", { quark: "asks" });
    expect(JSON.parse(textOf(operations.body)).operations).toMatchObject([{ name: "get" }]);
    // Its call asks the person here: it goes on as a task of the asking computer's.
    const shipping = await mac.asked("matter_quark_call", { quark: "asks", operation: "get" });
    expect(shipping.status).toBe(200);
    const task = taskOf(shipping.body);
    expect(task).toMatchObject({ status: "waiting" });
    if (!task) throw new Error("No task");
    const [card] = await mac.cards(1);
    expect(card).toMatchObject({ title: "Ship it?", caller: { name: "Matter on studio" } });
    // Read held while the person decides: answered here, the read answers its end.
    const read = mac.asked("matter_task", { task: task.id }, { waitMs: 50_000 });
    expect(await Promise.race([read.then(() => "read"), delay(300).then(() => "held")])).toBe(
      "held",
    );
    expect(await mac.answer(card?.id ?? "", "confirmed")).toBe(true);
    const ended = await read;
    expect(taskOf(ended.body)).toBeUndefined();
    expect(JSON.parse(textOf(ended.body))).toEqual({ shipped: true });
    // Read with no wait while it goes on, it says how it stands, and is its task still.
    const again = await mac.asked("matter_quark_call", { quark: "asks", operation: "get" });
    const second = taskOf(again.body);
    if (!second) throw new Error("No task");
    await mac.cards(1);
    const now = await mac.asked("matter_task", { task: second.id }, { waitMs: 0 });
    expect(taskOf(now.body)).toEqual({ id: second.id, status: "waiting" });
    // Cancelled through the door, its card goes.
    const cancelled = await mac.asked("matter_task_cancel", { task: second.id });
    expect(JSON.parse(textOf(cancelled.body))).toMatchObject({ status: "cancelled" });
    await mac.cards(0);
    // Unpaired while a read of a waiting task is held: the read answers 404, and its card goes.
    const third = taskOf(
      (await mac.asked("matter_quark_call", { quark: "asks", operation: "get" })).body,
    );
    if (!third) throw new Error("No task");
    await mac.cards(1);
    const held = mac.asked("matter_task", { task: third.id }, { waitMs: 50_000 });
    await delay(100);
    await mac.unpair();
    expect(await held).toMatchObject({ status: 404, notPaired: true });
    await mac.cards(0);
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "a call through the door whose request goes before its answer ends there, before it is a task",
  async () => {
    const mac = await macWithQuark("waits", "wait");
    const gone = new AbortController();
    const asking = mac
      .asked("matter_quark_call", { quark: "waits", operation: "get" }, {}, gone.signal)
      .catch(() => "gone");
    await mac.calls(1, 0);
    gone.abort();
    expect(await asking).toBe("gone");
    // Its operation there is interrupted: it ends, as a cancelled call does.
    const ended = await Promise.race([
      mac.calls(0, 1).then(() => "ended"),
      delay(10_000).then(() => "still running"),
    ]);
    expect(ended).toBe("ended");
  },
  60_000,
);
