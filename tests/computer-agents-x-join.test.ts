// X's half of agent links joined to Y's: this computer's helpers, its
// follower and its client asking another computer's real door, as the
// device this computer is paired as there. The other computer's agent
// process is the fake (`fixtures/fake-agent.mjs`): it starts a tree once
// per ID and ends it at the first follow.
import { watch } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, onTestFinished } from "vitest";
import type { HelpersDeps } from "../src/agent/helpers.ts";
import type { ComputerToolCall } from "../src/agent/protocol.ts";
import type { ComputerHelpersAnswer, ComputerToolAnswer } from "../src/contract/computer-agents.ts";
import { COMPUTER_PATH } from "../src/contract/computer-paths.ts";
import { Devices } from "../src/door/devices.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { startHome } from "../src/home/home-format.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { Agent } from "../src/server/agent.ts";
import { type AgentAskFailure, Computers } from "../src/server/computers.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { Updates } from "../src/updates/updates.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import { call, helperHarness, row } from "./helper-harness.ts";
import { installQuark } from "./home.ts";
import { owners } from "./main-owners.ts";
import { editPackage } from "./package-fixture.ts";
import { CODE } from "./pairing-fixture.ts";
import { fakeTailscale, tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const MAC = { id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" };
const STUDIO = { id: "00000000-0000-4000-8000-0000000000a1", name: "studio" };
const BUILD = { engine: "codex", description: "Fix the build", prompt: "Fix it." };

/** Answers once `file` holds a line with `fragment` in it, as it is written. */
const holding = (file: string, fragment: string) =>
  new Promise<void>((resolved) => {
    const holds = () =>
      readFile(file, "utf8").then(
        (text) => text.includes(fragment),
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

/** The Mac: a real Matter server and door, with the fake agent process,
 * this computer paired at it as a device; and its session there. */
/** The Mac's quark: none, the fixture whose operation asks the person
 * "Ship it?", or that one with a card that draws while its call runs. */
type MacQuark = "none" | "asks" | "asks with a running card";
const macHome = async (quark: MacQuark) => {
  if (quark === "none") return tempFolder("x-join-mac");
  const { home, source } = await fixture(await tempFolder("x-join-mac-quark"), {
    id: "asks",
    title: "Asks",
    thisRuntime: true,
    operationMember: "ship",
  });
  if (quark === "asks") return home;
  await editPackage(source, (manifest) => ({
    ...manifest,
    cards: { shipping: { title: "Shipping", running: true } },
    operations: (manifest.operations as Record<string, unknown>[]).map((operation) => ({
      ...operation,
      outputSchema: { type: "object", properties: { shipped: { type: "boolean" } } },
      card: "shipping",
    })),
  }));
  await installQuark(home, source);
  return home;
};
const theMacWith = (quark: MacQuark) =>
  Effect.promise(async () => {
    const withQuark = quark !== "none";
    const home = await macHome(quark);
    if (!withQuark) startHome(home);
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
    const origin = `https://mac.example.ts.net:${ADDRESS_PORT}`;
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
    const unpair = () =>
      runtime.runPromise(Devices.use((devices) => devices.unpair(paired.device.id)));
    /** The cards waiting there, once there are `count`. */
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
    const answer = (id: string) =>
      runtime.runPromise(
        ConfirmationAnswers.use((answers) => answers.resolve({ id, decision: "confirmed" })),
      );
    if (withQuark)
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
    return {
      port,
      origin,
      session: paired.token,
      told,
      unpair,
      cards,
      answer,
      device: paired.device.id,
    };
  });
const theMac = theMacWith("none");

/** This computer's Computers, with the Mac added as it is kept: its
 * address and its session there. */
const thisComputer = (mac: { port: number; origin: string; session: string }) =>
  Effect.promise(async () => {
    const home = await tempFolder("x-join-studio");
    await writeFile(join(home, "computer.json"), JSON.stringify(STUDIO));
    await writeFile(
      join(home, "computers.json"),
      JSON.stringify({
        computers: [{ ...MAC, origin: mac.origin, session: mac.session }],
      }),
    );
    const runtime = ManagedRuntime.make(
      Computers.layerWith(() => new URL(`http://127.0.0.1:${mac.port}`)).pipe(
        Layer.provideMerge(Updates.layerOff("0.0.0-test", false)),
        Layer.provideMerge(ThisComputer.layer),
        Layer.provideMerge(Devices.layerWith(fakeTailscale())),
        Layer.provideMerge(HomeFiles.layer),
        Layer.provide(Home.layerTest(home)),
      ),
    );
    onTestFinished(() => runtime.dispose());
    // What the agent process asks main, main asks the Mac.
    const ask: HelpersDeps["elsewhere"]["ask"] = (computer, asked) =>
      Effect.promise(() =>
        runtime.runPromise(
          Effect.result(
            Computers.use(
              (
                computers,
              ): Effect.Effect<ComputerToolAnswer | ComputerHelpersAnswer, AgentAskFailure> =>
                asked.kind === "tool"
                  ? computers.tool(computer, asked.call, Duration.millis(asked.withinMs))
                  : computers.follow(computer, asked.truth),
            ),
          ),
        ),
      ).pipe(
        Effect.flatMap((result) =>
          Result.isSuccess(result) ? Effect.succeed(result.success) : Effect.fail(result.failure),
        ),
      );
    const knownAs = (id: string) =>
      Effect.promise(() => runtime.runPromise(Computers.use((computers) => computers.knownAs(id))));
    /** What a tool of main's asks the Mac, main asks it. */
    const toolThere = (computer: string, call: ComputerToolCall) =>
      Effect.promise(() =>
        runtime.runPromise(
          Effect.result(
            Computers.use((computers) => computers.tool(computer, call, Duration.seconds(65))),
          ),
        ),
      ).pipe(
        Effect.flatMap((result) =>
          Result.isSuccess(result) ? Effect.succeed(result.success) : Effect.fail(result.failure),
        ),
      );
    return { ask, knownAs, toolThere };
  });

// tailscaleIn writes a #!/bin/sh stand-in; tailnet.ts looks for tailscale.exe on Windows.
it.live.skipIf(process.platform === "win32")(
  "a helper started here through the Mac's door: its end told here once; a stop reaches its tree there; Remove closes it there",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const { ask, knownAs } = yield* thisComputer(mac);
      // The Mac says the ID it knows this computer by: its device's there.
      expect(yield* knownAs(MAC.id)).toBe(mac.device);
      // One that isn't paired there is answered nothing of it.
      const stranger = yield* Effect.promise(() =>
        fetch(`http://127.0.0.1:${mac.port}${COMPUTER_PATH}`, { headers: { origin: mac.origin } }),
      );
      expect(stranger.status).not.toBe(200);
      expect(yield* Effect.promise(() => stranger.text())).not.toContain(mac.device);
      const h = yield* helperHarness({ elsewhere: { ask } });
      // As the endpoint resolves `on`: with the ID the Mac knows this computer by.
      const on = { id: MAC.id, name: MAC.name, device: yield* knownAs(MAC.id) };
      const started = yield* call(h, "sa1", BUILD, on);
      expect(started).toMatchObject({ failed: false });
      expect(started.text).toMatch(/^Started [0-9a-f]{32}$/);
      // Its row keeps the Mac's ID for this computer, which the Mac's address for it takes.
      const kept = (yield* h.parent.session.transcript()).find((entry) => entry.id === row("sa1"));
      expect(kept?.kind === "tool" && kept.subagent?.helper).toMatchObject({
        on: { id: MAC.id, name: MAC.name, device: mac.device },
      });
      const helper = started.text.slice("Started ".length);
      // Its end, by the follow through the door, told here once.
      yield* h.parent.whenEntry(
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.state === "done",
      );
      const ends = () =>
        h.parent.of("matter").filter((entry) => entry.id.startsWith(`elsewhere:${helper}:`));
      expect(ends().map((entry) => entry.text)).toEqual(["It answered"]);
      // A stop goes to its tree there by this computer's ID for it.
      yield* h.parent.session.subagent({ tool: "stop", input: { subagent: "Fix the build" } });
      yield* Effect.promise(() => holding(mac.told, `"kind":"call","device":`));
      const log = yield* Effect.promise(() => readFile(mac.told, "utf8"));
      expect(log).toContain(`"helper":"${helper}","tool":"stop"`);
      // Remove: the one follow naming none reaches the Mac before it is forgotten.
      expect(yield* h.helpers.computerAct(MAC.id, "stop")).toBe(0);
      yield* Effect.promise(() => holding(mac.told, `"helpers":[]`));
      expect(h.index.current).toEqual([]);
      // HEADER (links-y-9a): unpaired there, the Mac says so in Matter's own
      // word (`NOT_PAIRED_HEADER`), which this computer reads as unpaired.
      yield* Effect.promise(() => mac.unpair());
      const refused = yield* Effect.flip(
        ask(MAC.id, {
          kind: "tool",
          call: { tool: "matter_engines", input: {} },
          withinMs: 10_000,
        }),
      );
      expect(refused).toMatchObject({ _tag: "COMPUTER_UNPAIRED" });
    }),
  { timeout: 60_000 },
);

it.live.skipIf(process.platform === "win32")(
  "an agent here calls the Mac's quark through its door: a call that asks the person there is a task here, answered on the Mac's card, cancelled from here, and ended here by Unpair there",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMacWith("asks");
      const { toolThere, knownAs } = yield* thisComputer(mac);
      const on = { id: MAC.id, name: MAC.name, device: yield* knownAs(MAC.id) };
      // A cancel's ask of the Mac is held here until the test lets it go.
      const cancelAsked = yield* Deferred.make<void>();
      const cancelGoes = yield* Deferred.make<void>();
      const tools = testTools(yield* Effect.promise(() => tempFolder("x-join-tools")), {
        state: { hostStatus: "ready", quarks: [] } as never,
        main: {
          elsewhere: {
            on: (named) => Effect.succeed(named === "mac" ? on : undefined),
            tool: (...asked: Parameters<typeof toolThere>) =>
              asked[1].tool === MATTER_TOOLS.taskCancel
                ? Deferred.succeed(cancelAsked, undefined).pipe(
                    Effect.andThen(Deferred.await(cancelGoes)),
                    Effect.andThen(toolThere(...asked)),
                  )
                : toolThere(...asked),
          },
        },
      });
      onTestFinished(() => tools.dispose());
      const request = agentRequest(MATTER_AGENT);
      const called = (name: string, input: unknown) =>
        Effect.promise(() => tools.call(name, input, request));
      const json = (result: { content: unknown[] }) =>
        JSON.parse((result.content[0] as { text: string }).text);
      // Its quarks, read there.
      expect(json(yield* called(MATTER_TOOLS.quarks, { on: "mac" })).quarks).toMatchObject([
        { id: "asks" },
      ]);
      const ship = { on: "mac", quark: "asks", operation: "get" };
      // Asked there, a task here; the card there names this computer's agent.
      const first = json(yield* called(MATTER_TOOLS.quarkCall, ship));
      expect(first).toMatchObject({ ok: true, status: "waiting" });
      const [card] = yield* Effect.promise(() => mac.cards(1));
      expect(card).toMatchObject({ title: "Ship it?", caller: { name: "Matter on studio" } });
      expect(yield* Effect.promise(() => mac.answer(card?.id ?? ""))).toBe(true);
      yield* Effect.promise(() => tools.tasks.ended(first.task));
      expect(json(tools.tasks.status(first.task, MATTER_AGENT))).toEqual({ shipped: true });
      // Cancelled here, its card there goes, and the cancel answers only once
      // the Mac has confirmed it: plain cancelled, nothing left to check there.
      const second = json(yield* called(MATTER_TOOLS.quarkCall, ship));
      yield* Effect.promise(() => mac.cards(1));
      const cancel = yield* Effect.forkChild(
        called(MATTER_TOOLS.taskCancel, { task: second.task }),
      );
      yield* Deferred.await(cancelAsked);
      yield* Effect.yieldNow;
      expect(cancel.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(cancelGoes, undefined);
      expect(json(yield* Fiber.join(cancel))).toEqual({
        ok: true,
        task: second.task,
        status: "cancelled",
      });
      yield* Effect.promise(() => mac.cards(0));
      // Unpaired there while it waits: it ends here, saying so, and its card there goes.
      const third = json(yield* called(MATTER_TOOLS.quarkCall, ship));
      yield* Effect.promise(() => mac.cards(1));
      yield* Effect.promise(() => mac.unpair());
      yield* Effect.promise(() => tools.tasks.ended(third.task));
      expect(json(tools.tasks.status(third.task, MATTER_AGENT))).toMatchObject({
        ok: false,
        code: "COMPUTER_UNPAIRED",
      });
      yield* Effect.promise(() => mac.cards(0));
    }),
  { timeout: 90_000 },
);

it.live.skipIf(process.platform === "win32")(
  "a call of the Mac's quark whose card draws while it runs, ended there after the door answered, ends here",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMacWith("asks with a running card");
      const { toolThere, knownAs } = yield* thisComputer(mac);
      const on = { id: MAC.id, name: MAC.name, device: yield* knownAs(MAC.id) };
      const tools = testTools(yield* Effect.promise(() => tempFolder("x-join-card")), {
        state: { hostStatus: "ready", quarks: [] } as never,
        main: {
          elsewhere: {
            on: (named) => Effect.succeed(named === "mac" ? on : undefined),
            tool: toolThere,
          },
        },
      });
      onTestFinished(() => tools.dispose());
      const request = agentRequest(MATTER_AGENT);
      const shipping = yield* Effect.promise(() =>
        tools.call(MATTER_TOOLS.quarkCall, { on: "mac", quark: "asks", operation: "get" }, request),
      );
      const { task } = JSON.parse((shipping.content[0] as { text: string }).text);
      // The door has answered: the call goes on there as a task, its card waiting.
      const [card] = yield* Effect.promise(() => mac.cards(1));
      expect(yield* Effect.promise(() => mac.answer(card?.id ?? ""))).toBe(true);
      // Its end there reaches here: within the held read's bound, never a follow for ever.
      const ended = yield* Effect.promise(() => tools.tasks.ended(task)).pipe(
        Effect.timeoutOption(Duration.seconds(20)),
      );
      expect(ended._tag).toBe("Some");
      expect(
        JSON.parse((tools.tasks.status(task, MATTER_AGENT).content[0] as { text: string }).text),
      ).toEqual({ shipped: true });
    }),
  { timeout: 60_000 },
);
