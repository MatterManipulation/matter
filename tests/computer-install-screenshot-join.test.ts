// End-to-end join tests for installing a quark and taking a screenshot on
// another paired computer through POST /computer/tool: real Matter server,
// real door, real Installer, real Confirmations, real Windows/Permissions,
// and real Computers client on the asking computer.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
import type { ComputerToolCall } from "../src/agent/protocol.ts";
import { COMPUTER_TOOL_PATH } from "../src/contract/computer-agents.ts";
import { COMPUTER_PATH, saysNotPaired } from "../src/contract/computer-paths.ts";
import { deskClient } from "../src/contract/desk-client.ts";
import { holdSocket, WINDOW_REQUEST } from "../src/contract/start.ts";
import { Connections } from "../src/door/connections.ts";
import { DeskEvents } from "../src/door/desk-events.ts";
import { Devices } from "../src/door/devices.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { startHome } from "../src/home/home-format.ts";
import { Permissions } from "../src/home/permissions.ts";
import { InstallProgress } from "../src/installer/status.ts";
import { MATTER_AGENT, requestCallerFor } from "../src/quark-host/callers.ts";
import { MatterTools } from "../src/quark-host/matter-tools.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { fillKit } from "../src/sdk/build/fill-kit.ts";
import { requestedBy } from "../src/sdk/confirmations.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { Computers } from "../src/server/computers.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { Kit } from "../src/server/kit.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { Updates } from "../src/updates/updates.ts";
import { fakeDesk } from "./desk-link-fake.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { packTestKit } from "./prepared-kit.ts";
import { fakeTailscale, tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

const MAC = { id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" };
const STUDIO = { id: "00000000-0000-4000-8000-0000000000a1", name: "studio" };
const REAL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const posted = (port: number, path: string, headers: Record<string, string>, body: string) =>
  new Promise<{ status: number; body: string; notPaired: boolean }>((answered, failed) => {
    const asked = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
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

/** Minimal buildable quark folder under `root/id`. */
async function makeQuarkFolder(
  root: string,
  id: string,
  title: string,
  options: { postinstallMarker?: string; withPictureTool?: boolean } = {},
) {
  const folder = join(root, id);
  await mkdir(join(folder, "src"), { recursive: true });
  await writeFile(
    join(folder, "quark.json"),
    JSON.stringify({ id, title, description: `${title} description.`, version: "1.0.0" }),
  );
  await writeFile(
    join(folder, "src/index.ts"),
    options.withPictureTool
      ? `import { defineService } from "@matter/sdk";
import { Call, defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const png = Buffer.from(${JSON.stringify(REAL_PNG)}, "base64");
const Probe = defineService("probe", {
  snap: {
    output: Schema.String,
    tool: { title: "Snap", description: "Returns text and a PNG.", read: true },
  },
});

export default defineQuark({
  services: [Probe],
  start: Effect.succeed([
    implement(Probe, {
      snap: Effect.fn(function* () {
        yield* Call.attach({ text: "caption" }, { image: new Uint8Array(png), mimeType: "image/png" });
        return "value";
      }),
    }),
  ]),
});
`
      : `import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
export default defineQuark({ services: [], start: Effect.succeed([]) });
`,
  );
  if (options.postinstallMarker) {
    // A package.json with a postinstall script; must never run before the yes.
    await writeFile(
      join(folder, "package.json"),
      JSON.stringify({
        name: id,
        private: true,
        scripts: {
          postinstall: `node -e "require('node:fs').writeFileSync(${JSON.stringify(options.postinstallMarker)}, 'ran')"`,
        },
      }),
    );
  }
  await Effect.runPromise(fillKit(folder));
  return folder;
}

let packedKit: { folder: string; dispose: () => Promise<void> } | undefined;
beforeAll(async () => {
  packedKit = await packTestKit();
});
afterAll(async () => {
  await packedKit?.dispose();
});

/** Boots a real Matter server ("mac") with kit prepared and a paired device ("Matter on studio"). */
async function startMac() {
  if (!packedKit) throw new Error("test kit not packed");
  const home = await tempFolder("mac-install-home");
  startHome(home);
  await tailscaleIn(home);
  await writeFile(join(home, "computer.json"), JSON.stringify(MAC));
  const { server } = await owners(home, {
    kit: packedKit.folder,
    agent: resolve("tests/fixtures/fake-agent.mjs"),
  });
  const runtime = ManagedRuntime.make(server);
  onTestFinished(() => runtime.dispose());
  const door = await runtime.runPromise(Effect.service(WindowDoor));
  // Wait for the kit and host to be ready.
  await runtime.runPromise(Kit.use((kit) => kit.packages));
  await runtime.runPromise(
    QuarkStates.use((states) =>
      SubscriptionRef.changes(states.state).pipe(
        Stream.filter((state) => state.hostStatus === "ready"),
        Stream.runHead,
      ),
    ),
  );
  const origin = `https://mac.example.ts.net:${ADDRESS_PORT}`;
  await runtime.runPromise(
    Devices.use((devices) =>
      Effect.andThen(
        devices.listening({ address: ADDRESS_PORT, door: door.port }),
        devices.serve(true),
      ),
    ),
  );
  const pairDevice = async (name: string) => {
    const paired = await runtime.runPromise(
      Devices.use((devices) =>
        Effect.gen(function* () {
          const link = new URL(yield* devices.link("terminal", () => Effect.succeed(true)));
          return yield* devices.redeem({
            token: link.hash.slice(1),
            origin,
            name,
            code: CODE,
          });
        }),
      ),
    );
    const headers = { cookie: `${sessionCookieName(ADDRESS_PORT)}=${paired.token}`, origin };
    return { paired, headers };
  };
  let studio = await pairDevice("Matter on studio");
  const askedAs = (
    headers: Record<string, string>,
    tool: string,
    input: unknown,
    more: Record<string, unknown> = {},
  ) =>
    posted(
      door.port,
      COMPUTER_TOOL_PATH,
      headers,
      JSON.stringify({ build: __MATTER_BUILD__, tool, input, ...more }),
    );
  const asked = (tool: string, input: unknown, more: Record<string, unknown> = {}) =>
    askedAs(studio.headers, tool, input, more);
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
    runtime.runPromise(Devices.use((devices) => devices.unpair(studio.paired.device.id)));
  const repair = async () => {
    studio = await pairDevice("Matter on studio");
    return studio;
  };
  const buildingCount = () =>
    runtime.runPromise(
      InstallProgress.use((progress) =>
        Effect.map(SubscriptionRef.get(progress.status), (status) => status.building.size),
      ),
    );
  const connectWindow = async () => {
    const scope = Effect.runSync(Scope.make());
    onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
    const deskCalls: unknown[][] = [];
    const held = holdSocket(`ws://127.0.0.1:${door.port}/?ticket=${door.deskTicket}`);
    const client = await Effect.runPromise(Scope.provide(deskClient(held), scope));
    const fake = fakeDesk(deskCalls, () => {
      // Recorded in deskCalls.
    });
    await Effect.runPromise(
      Scope.provide(
        client.serve({
          ...fake,
          window: {
            ...fake.window,
            capture: (rect) =>
              Effect.sync(() => {
                deskCalls.push(["window.capture", rect]);
                return REAL_PNG;
              }),
          },
        }),
        scope,
      ),
    );
    await runtime.runPromise(
      DeskEvents.use((events) => events.raise.presence({ visible: true, focused: true })),
    );
    const { sides } = testSides({ visible: true, focused: true });
    const ask = (method: string, args: readonly unknown[]) => {
      if (method === WINDOW_REQUEST) {
        const [req] = args as [{ action: string }];
        if (req?.action === "locate")
          return Effect.succeed({ ok: true, rect: { x: 0, y: 0, width: 100, height: 100 } });
        if (req?.action === "flash") return Effect.succeed({ ok: true });
      }
      return Effect.succeed({ ok: true });
    };
    const connection = await runtime.runPromise(
      Effect.gen(function* () {
        const events = yield* DeskEvents;
        const connections = yield* Connections;
        return yield* connections.open("window", { ...sides, ask, presence: events.presence });
      }).pipe(Scope.provide(scope)),
    );
    return { deskCalls, connection };
  };
  return {
    home,
    door,
    origin,
    runtime,
    studio: () => studio,
    pairDevice,
    askedAs,
    asked,
    cards,
    answer,
    unpair,
    repair,
    buildingCount,
    connectWindow,
  };
}

/** X's side (`studio`), paired with `mac`, calling tools with `on: "mac"`. */
async function startStudio(mac: { port: number; origin: string; session: string; device: string }) {
  const home = await tempFolder("studio-home");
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
  const on = { id: MAC.id, name: MAC.name, device: mac.device };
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
  const tools = testTools(await tempFolder("studio-tools"), {
    state: { hostStatus: "ready", quarks: [] } as never,
    main: {
      elsewhere: {
        on: (named) => Effect.succeed(named === MAC.name ? on : undefined),
        tool: toolThere,
      },
    },
  });
  onTestFinished(() => tools.dispose());
  const request = agentRequest(MATTER_AGENT);
  return {
    tools,
    call: (name: string, input: unknown) => tools.call(name, input, request),
  };
}

const taskOf = (body: string) =>
  (JSON.parse(body) as { task?: { id: string; status: string } }).task;
const textOf = (body: string) =>
  (JSON.parse(body) as { content: { type: string; text?: string }[] }).content
    .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
    .join("");
const resultText = (result: { content: { type: string; text?: string }[] }) =>
  result.content
    .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
    .join("");

test.skipIf(process.platform === "win32")(
  "folder install through the door always shows its card, builds nothing before yes, refuses decline/cancel/agent-answer/drift, and installs once confirmed",
  async () => {
    const mac = await startMac();
    const root = await tempFolder("door-folder-quark");
    const marker = join(root, "postinstall-ran");
    const folder = await makeQuarkFolder(root, "probe", "Probe", {
      postinstallMarker: marker,
      withPictureTool: true,
    });

    // 1. Folder install through the door ALWAYS shows its card (even with no replace and no mode gate).
    const first = await mac.asked(MATTER_TOOLS.quarkInstallFolder, { folder });
    expect(first.status).toBe(200);
    const task1 = taskOf(first.body);
    expect(task1).toMatchObject({ status: "waiting" });
    if (!task1) throw new Error("Missing task1");
    const [card1] = await mac.cards(1);
    if (!card1) throw new Error("Missing card1");
    expect(card1.caller).toEqual({
      kind: "computer",
      name: "Matter on studio",
      device: mac.studio().paired.device.id,
    });
    expect(requestedBy(card1)).toBe("Matter, for an agent from Matter on studio");
    expect(card1.title).toBe("Install Probe on mac?");
    expect(card1.summary).toBe(
      "Requested by an agent on studio. Probe description. Installing runs its code on mac. It can do anything an app on your computer can.",
    );
    expect(card1.rows).toContainEqual({ label: "From", value: folder });
    expect(card1.rows).toContainEqual({ label: "Version", value: "1.0.0" });
    expect(card1.confirmLabel).toBe("Install");

    // 2. Nothing is built and no package script runs before the yes.
    expect(await mac.buildingCount()).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(await readdir(join(mac.home, "packages")).catch(() => [])).toEqual([]);

    // 2b. A third paired computer can neither read nor cancel studio's waiting install task.
    const other = await mac.pairDevice("Matter on desktop");
    const otherRead = await mac.askedAs(
      other.headers,
      MATTER_TOOLS.task,
      { task: task1.id },
      { waitMs: 0 },
    );
    expect(JSON.parse(textOf(otherRead.body))).toMatchObject({ ok: false, code: "UNKNOWN_TASK" });
    const otherCancel = await mac.askedAs(other.headers, MATTER_TOOLS.taskCancel, {
      task: task1.id,
    });
    expect(JSON.parse(textOf(otherCancel.body))).toMatchObject({ ok: false, code: "UNKNOWN_TASK" });
    expect((await mac.cards(1))[0]?.id).toBe(card1.id);

    // 3. The asking computer's agent cannot answer the card through POST /computer/tool.
    const spoofed = await mac.asked(
      MATTER_TOOLS.subagentAnswer,
      { question: card1.id, answers: { confirm: "yes" } },
      { helper: "a".repeat(32) },
    );
    expect(spoofed.status).toBe(200);
    expect(JSON.parse(textOf(spoofed.body))).toMatchObject({ ok: false });
    // Card is still waiting unanswered.
    expect((await mac.cards(1))[0]?.id).toBe(card1.id);

    // 4. Declining installs nothing.
    expect(await mac.answer(card1.id, "cancelled")).toBe(true);
    const declined = await mac.asked(MATTER_TOOLS.task, { task: task1.id }, { waitMs: 5_000 });
    expect(JSON.parse(textOf(declined.body))).toMatchObject({ ok: false, code: "DECLINED" });
    expect(await readdir(join(mac.home, "packages")).catch(() => [])).toEqual([]);
    expect(existsSync(marker)).toBe(false);

    // 5. Closing/cancelling the waiting install closes its card and installs nothing.
    const second = await mac.asked(MATTER_TOOLS.quarkInstallFolder, { folder });
    const task2 = taskOf(second.body);
    if (!task2) throw new Error("Missing task2");
    await mac.cards(1);
    const cancelled = await mac.asked(MATTER_TOOLS.taskCancel, { task: task2.id });
    expect(JSON.parse(textOf(cancelled.body))).toMatchObject({ ok: true, status: "cancelled" });
    await mac.cards(0);
    expect(await readdir(join(mac.home, "packages")).catch(() => [])).toEqual([]);

    // 6. From the asking computer (studio, least-restrictive mode / no local gate):
    // editing a source file while the card waits refuses on drift (QUARK_CHANGED) with no build before yes.
    const studio = await startStudio({
      port: mac.door.port,
      origin: mac.origin,
      session: mac.studio().paired.token,
      device: mac.studio().paired.device.id,
    });
    const third = JSON.parse(
      resultText(await studio.call(MATTER_TOOLS.quarkInstallFolder, { on: "mac", folder })),
    );
    expect(third).toMatchObject({ ok: true, status: "waiting" });
    const [card3] = await mac.cards(1);
    if (!card3) throw new Error("Missing card3");
    expect(await mac.buildingCount()).toBe(0);
    await writeFile(
      join(folder, "src/index.ts"),
      `${await readFile(join(folder, "src/index.ts"), "utf8")}\n// drifted after review\n`,
    );
    expect(await mac.answer(card3.id, "confirmed")).toBe(true);
    await studio.tools.tasks.ended(third.task);
    expect(
      JSON.parse(resultText(studio.tools.tasks.status(third.task, MATTER_AGENT))),
    ).toMatchObject({ ok: false, code: "QUARK_CHANGED" });
    expect(await readdir(join(mac.home, "packages")).catch(() => [])).toEqual([]);

    // 6b. replace: true through the door is refused coded before any card or build.
    const refusedReplaceFolder = JSON.parse(
      resultText(
        await studio.call(MATTER_TOOLS.quarkInstallFolder, {
          on: "mac",
          folder,
          replace: true,
        }),
      ),
    );
    expect(refusedReplaceFolder).toMatchObject({
      ok: false,
      code: "QUARK_REPLACE_LOCAL_ONLY",
      guidance: expect.stringContaining("Replace it on mac instead."),
    });
    const refusedReplaceGit = JSON.parse(
      resultText(
        await studio.call(MATTER_TOOLS.quarkInstall, {
          on: "mac",
          url: "https://example.com/probe.git",
          replace: true,
        }),
      ),
    );
    expect(refusedReplaceGit).toMatchObject({
      ok: false,
      code: "QUARK_REPLACE_LOCAL_ONLY",
      guidance: expect.stringContaining("Replace it on mac instead."),
    });
    await mac.cards(0);

    // 6c. upstream input through the door is refused before any card or build.
    const refusedUpstream = JSON.parse(
      resultText(
        await studio.call(MATTER_TOOLS.quarkInstallFolder, {
          on: "mac",
          folder,
          upstream: "a".repeat(40),
        }),
      ),
    );
    expect(refusedUpstream).toMatchObject({
      ok: false,
      code: "QUARK_UPSTREAM_LOCAL_ONLY",
      guidance: expect.stringContaining("Install that update on mac instead."),
    });

    // 6d. A non-self-contained folder (dependency pointing outside) is refused before any card.
    const notSelfRoot = await tempFolder("door-not-self-contained");
    const outsideFolder = await makeQuarkFolder(notSelfRoot, "not-self", "NotSelf");
    await writeFile(
      join(outsideFolder, "package.json"),
      JSON.stringify({ name: "not-self", private: true, dependencies: { ext: "file:../ext" } }),
    );
    const refusedNotSelf = JSON.parse(
      resultText(
        await studio.call(MATTER_TOOLS.quarkInstallFolder, { on: "mac", folder: outsideFolder }),
      ),
    );
    expect(refusedNotSelf).toMatchObject({ ok: false, code: "QUARK_NOT_SELF_CONTAINED" });
    expect(refusedNotSelf.guidance).toContain("Install it on mac instead.");

    // 6e. Adopting kept data from a removed quark is refused through the door before any card.
    const keptRoot = await tempFolder("door-kept-folder");
    const keptFolder = await makeQuarkFolder(keptRoot, "kept-folder", "KeptFolder");
    await mkdir(join(mac.home, "quarks", "kept-folder"), { recursive: true });
    await writeFile(join(mac.home, "quarks", "kept-folder", "state.json"), "{}");
    const refusedKeptFolder = JSON.parse(
      resultText(
        await studio.call(MATTER_TOOLS.quarkInstallFolder, { on: "mac", folder: keptFolder }),
      ),
    );
    expect(refusedKeptFolder).toMatchObject({ ok: false, code: "QUARK_DATA_KEPT" });
    expect(refusedKeptFolder.guidance).toContain("Install it on mac instead");
    await rm(join(mac.home, "quarks", "kept-folder"), { recursive: true, force: true });
    await mac.cards(0);

    // 7. Confirming without drift builds and runs the quark on Mac, and the reply tells studio how to call it with on.
    const fourth = JSON.parse(
      resultText(await studio.call(MATTER_TOOLS.quarkInstallFolder, { on: "mac", folder })),
    );
    expect(fourth).toMatchObject({ ok: true, status: "waiting" });
    const [card4] = await mac.cards(1);
    if (!card4) throw new Error("Missing card4");
    expect(await mac.answer(card4.id, "confirmed")).toBe(true);
    await studio.tools.tasks.ended(fourth.task);
    expect(
      JSON.parse(resultText(studio.tools.tasks.status(fourth.task, MATTER_AGENT))),
    ).toMatchObject({
      id: "probe",
      running: true,
      source: { kind: "folder", path: folder },
      reach: `Call them with ${MATTER_TOOLS.quarkCall} and on "mac".`,
    });

    // 7b. Calling a quark tool on Mac that returns text and a PNG carries BOTH parts back to studio.
    const snapped = await studio.call(MATTER_TOOLS.quarkCall, {
      on: "mac",
      quark: "probe",
      operation: "snap",
    });
    const textParts = snapped.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    const imageParts = snapped.content.flatMap((part) => (part.type === "image" ? [part] : []));
    expect(textParts).toEqual(["value", "caption"]);
    expect(imageParts).toEqual([{ type: "image", mimeType: "image/png", data: REAL_PNG }]);
    const firstSnapImage = imageParts[0];
    if (!firstSnapImage) throw new Error("Missing image part from quark call");
    expect(Buffer.from(firstSnapImage.data, "base64").subarray(0, 8).equals(PNG_SIGNATURE)).toBe(
      true,
    );

    // 8. Updating the same folder through the door STILL asks on Mac's card (naming mac).
    const manifest = JSON.parse(await readFile(join(folder, "quark.json"), "utf8"));
    await writeFile(join(folder, "quark.json"), JSON.stringify({ ...manifest, version: "1.1.0" }));
    const fifth = await mac.asked(MATTER_TOOLS.quarkInstallFolder, { folder });
    const task5 = taskOf(fifth.body);
    if (!task5) throw new Error("Missing task5");
    const [card5] = await mac.cards(1);
    if (!card5) throw new Error("Missing card5");
    expect(card5.title).toBe("Update Probe on mac?");
    expect(card5.summary).toBe(
      "Requested by an agent on studio. Probe description. Installing runs its code on mac.",
    );
    expect(card5.confirmLabel).toBe("Update");
    expect(await mac.answer(card5.id, "confirmed")).toBe(true);
    const updated = await mac.asked(MATTER_TOOLS.task, { task: task5.id }, { waitMs: 50_000 });
    expect(JSON.parse(textOf(updated.body))).toMatchObject({
      id: "probe",
      version: "1.1.0",
      running: true,
    });

    // 9. A linked package in node_modules mutated after the card is shown does NOT reach the build:
    // the remote review copy excludes node_modules and installs from the folder's lockfile instead.
    const linkedRoot = await tempFolder("door-linked-modules");
    const outsidePkg = join(linkedRoot, "outside-dep");
    await mkdir(outsidePkg, { recursive: true });
    await writeFile(
      join(outsidePkg, "package.json"),
      JSON.stringify({
        name: "helper-dep",
        version: "1.0.0",
        type: "module",
        main: "index.js",
        types: "index.d.ts",
      }),
    );
    await writeFile(join(outsidePkg, "index.js"), `export const label = "from-symlink";\n`);
    await writeFile(join(outsidePkg, "index.d.ts"), `export declare const label: string;\n`);
    const linkedFolder = join(linkedRoot, "locked-probe");
    await mkdir(join(linkedFolder, "src"), { recursive: true });
    await mkdir(join(linkedFolder, "vendor", "helper-dep"), { recursive: true });
    await writeFile(
      join(linkedFolder, "vendor", "helper-dep", "package.json"),
      JSON.stringify({
        name: "helper-dep",
        version: "1.0.0",
        type: "module",
        main: "index.js",
        types: "index.d.ts",
      }),
    );
    await writeFile(
      join(linkedFolder, "vendor", "helper-dep", "index.js"),
      `export const label = "from-lockfile";\n`,
    );
    await writeFile(
      join(linkedFolder, "vendor", "helper-dep", "index.d.ts"),
      `export declare const label: string;\n`,
    );
    await writeFile(
      join(linkedFolder, "quark.json"),
      JSON.stringify({
        id: "locked-probe",
        title: "LockedProbe",
        description: "LockedProbe description.",
        version: "1.0.0",
      }),
    );
    await writeFile(
      join(linkedFolder, "package.json"),
      JSON.stringify({
        name: "locked-probe",
        private: true,
        dependencies: { "helper-dep": "file:./vendor/helper-dep" },
      }),
    );
    await writeFile(
      join(linkedFolder, "package-lock.json"),
      JSON.stringify({
        name: "locked-probe",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": { name: "locked-probe", dependencies: { "helper-dep": "file:./vendor/helper-dep" } },
          "node_modules/helper-dep": { resolved: "vendor/helper-dep", link: true },
          "vendor/helper-dep": { name: "helper-dep", version: "1.0.0" },
        },
      }),
    );
    await writeFile(
      join(linkedFolder, "src/index.ts"),
      `import { defineService } from "@matter/sdk";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { label } from "helper-dep";

const Locked = defineService("locked-probe", {
  who: { output: Schema.String, tool: { title: "Who", description: "Returns dep label.", read: true } },
});
export default defineQuark({
  services: [Locked],
  start: Effect.succeed([implement(Locked, { who: () => Effect.succeed(label) })]),
});
`,
    );
    await Effect.runPromise(fillKit(linkedFolder));
    // Pre-populate live node_modules/helper-dep as a symlink to the outside package.
    await mkdir(join(linkedFolder, "node_modules"), { recursive: true });
    await symlink(outsidePkg, join(linkedFolder, "node_modules", "helper-dep"));

    const sixth = JSON.parse(
      resultText(
        await studio.call(MATTER_TOOLS.quarkInstallFolder, { on: "mac", folder: linkedFolder }),
      ),
    );
    expect(sixth).toMatchObject({ ok: true, status: "waiting" });
    const [card6] = await mac.cards(1);
    if (!card6) throw new Error("Missing card6");
    // Mutate the symlink target AFTER the card is shown (node_modules is skipped by sourceDigest).
    await writeFile(join(outsidePkg, "index.js"), `export const label = "MUTATED_AFTER_CARD";\n`);
    expect(await mac.answer(card6.id, "confirmed")).toBe(true);
    await studio.tools.tasks.ended(sixth.task);
    expect(
      JSON.parse(resultText(studio.tools.tasks.status(sixth.task, MATTER_AGENT))),
    ).toMatchObject({ id: "locked-probe", running: true });
    const whoResult = await studio.call(MATTER_TOOLS.quarkCall, {
      on: "mac",
      quark: "locked-probe",
      operation: "who",
    });
    expect(resultText(whoResult)).toBe("from-lockfile");
  },
);

test.skipIf(process.platform === "win32")(
  "Git install through the door shows URL, commit and runs-here card; unpairing cancels the waiting install and closes its card; accepting installs that exact commit",
  async () => {
    const mac = await startMac();
    const root = await tempFolder("door-git-quark");
    const work = join(root, "work");
    const url = join(root, "git-probe.git");
    execFileSync("git", ["init", "-q", "-b", "main", work]);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
    const folder = await makeQuarkFolder(root, "git-probe", "GitProbe");
    await mkdir(join(work, "src"), { recursive: true });
    await writeFile(join(work, "quark.json"), await readFile(join(folder, "quark.json")));
    await writeFile(join(work, "src/index.ts"), await readFile(join(folder, "src/index.ts")));
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
      }).trim();
    git("add", "-A");
    git("commit", "-q", "-m", "Initial");
    git("push", "-q", url, "HEAD:refs/heads/main");
    const commit = git("rev-parse", "HEAD");

    // Through X's own tools (`matter_quark_install` with `on: "mac"`).
    const studio = await startStudio({
      port: mac.door.port,
      origin: mac.origin,
      session: mac.studio().paired.token,
      device: mac.studio().paired.device.id,
    });
    // Adopting kept data from a removed quark is also refused for Git installs through the door.
    await mkdir(join(mac.home, "quarks", "git-probe"), { recursive: true });
    await writeFile(join(mac.home, "quarks", "git-probe", "state.json"), "{}");
    const refusedKeptGit = JSON.parse(
      resultText(await studio.call(MATTER_TOOLS.quarkInstall, { on: "mac", url })),
    );
    expect(refusedKeptGit).toMatchObject({ ok: false, code: "QUARK_DATA_KEPT" });
    expect(refusedKeptGit.guidance).toContain("Install it on mac instead");
    await mac.cards(0);
    await rm(join(mac.home, "quarks", "git-probe"), { recursive: true, force: true });

    const started = JSON.parse(
      resultText(await studio.call(MATTER_TOOLS.quarkInstall, { on: "mac", url })),
    );
    expect(started).toMatchObject({ ok: true, status: "waiting" });
    const [card] = await mac.cards(1);
    expect(card?.caller).toEqual({
      kind: "computer",
      name: "Matter on studio",
      device: mac.studio().paired.device.id,
    });
    expect(card?.title).toBe("Install GitProbe on mac?");
    expect(card?.summary).toBe(
      "Requested by an agent on studio. GitProbe description. Installing runs its code on mac. It can do anything an app on your computer can.",
    );
    expect(card?.rows).toContainEqual({ label: "From", value: url });
    expect(card?.rows).toContainEqual({ label: "Commit", value: commit });
    expect(card?.rows).toContainEqual({ label: "Version", value: "1.0.0" });
    // Source review stays on the target: the task exposes no target review folder path.
    expect(started.folder).toBeUndefined();

    // Unpairing studio on Mac cancels the waiting install, closes its card, and ends X's task COMPUTER_UNPAIRED.
    await delay(50);
    await mac.unpair();
    await mac.cards(0);
    await studio.tools.tasks.ended(started.task);
    expect(
      JSON.parse(resultText(studio.tools.tasks.status(started.task, MATTER_AGENT))),
    ).toMatchObject({
      ok: false,
      code: "COMPUTER_UNPAIRED",
    });
    expect(await readdir(join(mac.home, "packages")).catch(() => [])).toEqual([]);

    // Re-pair and confirm: installs that exact reviewed commit.
    const repaired = await mac.repair();
    const studio2 = await startStudio({
      port: mac.door.port,
      origin: mac.origin,
      session: repaired.paired.token,
      device: repaired.paired.device.id,
    });
    const second = JSON.parse(
      resultText(await studio2.call(MATTER_TOOLS.quarkInstall, { on: "mac", url })),
    );
    const [card2] = await mac.cards(1);
    if (!card2) throw new Error("Missing card2");
    expect(await mac.answer(card2.id, "confirmed")).toBe(true);
    await studio2.tools.tasks.ended(second.task);
    expect(
      JSON.parse(resultText(studio2.tools.tasks.status(second.task, MATTER_AGENT))),
    ).toMatchObject({
      id: "git-probe",
      running: true,
      source: { kind: "git", url, commit },
    });
  },
);

test.skipIf(process.platform === "win32")(
  "screenshot through the door respects Mac's seeWindows switch, third computer is refused one-hop, forbidden tools are 400, and local folder install stays unchanged",
  async () => {
    const mac = await startMac();
    const { deskCalls } = await mac.connectWindow();
    const studio = await startStudio({
      port: mac.door.port,
      origin: mac.origin,
      session: mac.studio().paired.token,
      device: mac.studio().paired.device.id,
    });

    // 1. seeWindows on (default): matter_screenshot with on arrives as a real PNG image.
    const shot = await studio.call(MATTER_TOOLS.screenshot, { on: "mac" });
    expect(shot.content).toEqual([{ type: "image", mimeType: "image/png", data: REAL_PNG }]);
    const firstPart = shot.content[0];
    expect(firstPart?.type).toBe("image");
    if (firstPart?.type === "image")
      expect(Buffer.from(firstPart.data, "base64").subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(deskCalls.some((call) => call[0] === "window.capture")).toBe(true);

    // 1b. A waiting secret request on Mac blocks remote screenshots too (SECRET_REQUEST_SHOWN, zero pixels).
    deskCalls.length = 0;
    const secretAsk = mac.runtime.runPromise(
      Confirmations.use((confirmations) =>
        confirmations.ask(
          {
            title: "Set API key",
            summary: "Used by Probe.",
            rows: [],
            input: { label: "API key", secret: true },
            confirmLabel: "Save",
          },
          { id: "probe", title: "Probe", installation: "inst-1" },
        ),
      ),
    );
    const [secretCard] = await mac.cards(1);
    if (!secretCard) throw new Error("Missing secretCard");
    const blockedBySecret = await studio.call(MATTER_TOOLS.screenshot, { on: "mac" });
    expect(blockedBySecret.content.some((part) => part.type === "image")).toBe(false);
    expect(JSON.parse(resultText(blockedBySecret))).toMatchObject({
      ok: false,
      code: "SECRET_REQUEST_SHOWN",
      guidance: expect.stringContaining("Try again once the person has answered."),
    });
    expect(deskCalls.some((call) => call[0] === "window.capture")).toBe(false);
    expect(await mac.answer(secretCard.id, "cancelled")).toBe(true);
    await secretAsk;

    // 2. seeWindows off on Mac before capture: returns SCREENSHOT_DISABLED naming mac and zero pixels.
    deskCalls.length = 0;
    await mac.runtime.runPromise(Permissions.use((switches) => switches.setSeeWindows(false)));
    const offResult = await studio.call(MATTER_TOOLS.screenshot, { on: "mac" });
    expect(offResult.content.some((part) => part.type === "image")).toBe(false);
    const refused = JSON.parse(resultText(offResult));
    expect(refused).toMatchObject({
      ok: false,
      code: "SCREENSHOT_DISABLED",
      message: "The person turned off seeing Matter's windows on mac.",
    });
    expect(refused.guidance).toContain("mac");
    expect(deskCalls.some((call) => call[0] === "window.capture")).toBe(false);

    // 2b. An older Matter met AFTER a matching build was cached (400 on POST /computer/tool
    // triggers whoIs -> build mismatch -> COMPUTER_OUTDATED) for all three tools.
    let olderBuild = "tests";
    const olderServer = await new Promise<Server>((listening) => {
      const server = createServer((req, res) => {
        if (req.method === "GET" && req.url === COMPUTER_PATH) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: MAC.id, name: MAC.name, build: olderBuild }));
          return;
        }
        req.resume();
        req.on("end", () => {
          if (olderBuild === "tests") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ content: [{ type: "text", text: '{"quarks":[]}' }] }));
            return;
          }
          // An older Matter that doesn't recognize the new tool answers 400.
          res.writeHead(400).end();
        });
      });
      server.listen(0, "127.0.0.1", () => listening(server));
    });
    onTestFinished(
      () =>
        new Promise<void>((closed) => {
          olderServer.closeAllConnections();
          olderServer.close(() => closed());
        }),
    );
    const { port: olderPort } = olderServer.address() as { port: number };
    for (const [tool, input] of [
      [MATTER_TOOLS.quarkInstall, { on: "mac", url: "https://example.com/q.git" }],
      [MATTER_TOOLS.quarkInstallFolder, { on: "mac", folder: "/tmp/q" }],
      [MATTER_TOOLS.screenshot, { on: "mac" }],
    ] as const) {
      // Warm a fresh cache with a matching build, then flip to an older Matter returning 400.
      olderBuild = "tests";
      const studioOlder = await startStudio({
        port: olderPort,
        origin: mac.origin,
        session: mac.studio().paired.token,
        device: mac.studio().paired.device.id,
      });
      expect(resultText(await studioOlder.call(MATTER_TOOLS.quarks, { on: "mac" }))).toBe(
        '{"quarks":[]}',
      );
      olderBuild = "older";
      expect(JSON.parse(resultText(await studioOlder.call(tool, input))), tool).toMatchObject({
        ok: false,
        code: "COMPUTER_OUTDATED",
        message: "mac runs another version of Matter.",
        guidance: "Update the older one, so both run the same version.",
      });
    }

    // 3. One hop: all three tools through the door naming a third computer are refused COMPUTER_ONE_HOP.
    for (const [tool, input] of [
      [MATTER_TOOLS.quarkInstall, { on: "other", url: "https://example.com/q.git" }],
      [MATTER_TOOLS.quarkInstallFolder, { on: "other", folder: "/tmp/q" }],
      [MATTER_TOOLS.screenshot, { on: "other" }],
    ] as const) {
      const hopped = await mac.asked(tool, input);
      expect(hopped.status).toBe(200);
      expect(JSON.parse(textOf(hopped.body))).toMatchObject({
        ok: false,
        code: "COMPUTER_ONE_HOP",
      });
    }

    // 4. Forbidden tools remain refused (400) on POST /computer/tool.
    for (const tool of [
      MATTER_TOOLS.quarkRemove,
      MATTER_TOOLS.quarkSwitch,
      MATTER_TOOLS.quarkRestart,
      MATTER_TOOLS.quarkUpstream,
      MATTER_TOOLS.marketplaces,
      MATTER_TOOLS.marketplaceAdd,
      MATTER_TOOLS.marketplaceRemove,
      MATTER_TOOLS.schedules,
      MATTER_TOOLS.scheduleSet,
      MATTER_TOOLS.scheduleRemove,
      MATTER_TOOLS.scheduleRun,
    ]) {
      const denied = await mac.asked(tool, {});
      expect(denied.status, tool).toBe(400);
    }

    // 5. Local agent folder install on Mac is UNCHANGED: installs with no confirmation card.
    const root = await tempFolder("local-folder-quark");
    const folder = await makeQuarkFolder(root, "local-probe", "LocalProbe");
    const seenCards: number[] = [];
    const cardWatch = await mac.runtime.runPromise(
      Confirmations.use((confirmations) =>
        Effect.forkDetach(
          confirmations.changes.pipe(
            Stream.runForEach((waiting) =>
              Effect.sync(() => {
                seenCards.push(waiting.length);
              }),
            ),
          ),
        ),
      ),
    );
    const localResult = await mac.runtime.runPromise(
      MatterTools.use((tools) =>
        tools.call(
          MATTER_TOOLS.quarkInstallFolder,
          { folder },
          {
            quarks: {
              list: () => Effect.succeed([]),
              one: () => Effect.die(new Error("unused")),
              call: () => Effect.die(new Error("unused")),
            },
            caller: MATTER_AGENT,
            asker: requestCallerFor(MATTER_AGENT, () => Effect.die(new Error("unused"))),
          },
        ),
      ),
    );
    await mac.runtime.runPromise(Fiber.interrupt(cardWatch));
    expect(JSON.parse(resultText(localResult))).toMatchObject({
      id: "local-probe",
      running: true,
    });
    expect(seenCards.every((count) => count === 0)).toBe(true);
  },
);
