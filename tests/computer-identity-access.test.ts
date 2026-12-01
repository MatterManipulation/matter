import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import { onTestFinished, test } from "vitest";
import { COMPUTER_TOOL_PATH, COMPUTER_TOOLS } from "../src/contract/computer-agents.ts";
import { doorClient } from "../src/contract/door-client.ts";
import { holdSocket } from "../src/contract/start.ts";
import { Connections } from "../src/door/connections.ts";
import { type Approves, Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { PLATFORM, ThisComputer } from "../src/home/computer.ts";
import { startHome } from "../src/home/home-format.ts";
import { NativeRpcs } from "../src/quark-host/rpc.ts";
import { detectedIcon } from "../src/sdk/computer-icons.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { Computers } from "../src/server/computers.ts";
import { type Handled, registerDoorHandlers } from "../src/server/door-handlers.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { listenerServices, listening } from "./listener-fixture.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { heardOn, testSides } from "./test-connection.ts";

const STUDIO = { id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e", name: "studio" };
const MAC = { id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" };

async function homeOf(self: { id: string; name: string }) {
  const home = await tempFolder(`identity-${self.name}`);
  startHome(home);
  await tailscaleIn(home);
  await writeFile(join(home, "computer.json"), JSON.stringify(self));
  return home;
}

it.effect.skipIf(process.platform === "win32")(
  "a paired device can rename this computer and pick its icon, telling its window; the desk is refused",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeOf(STUDIO));
      const { layer } = yield* Effect.promise(() => owners(home));
      yield* Effect.gen(function* () {
        const connections = yield* Connections;
        const win = testSides();
        const phone = testSides();
        yield* connections.open("window", win.sides);
        const device = yield* connections.open({ device: "a-device" }, phone.sides);
        const desk = yield* connections.open("desk", {
          ...testSides().sides,
          ask: () => Effect.void,
        });
        const door = makeDoor<Handled>(() => {});
        yield* registerDoorHandlers(door);
        const self = yield* (yield* ThisComputer).now;

        expect(yield* door.dispatch(device, "matter.computers.rename", ["lab"])).toEqual({
          ok: true,
          value: { ...self, name: "lab" },
        });
        expect(yield* door.dispatch(device, "matter.computers.icon", ["cloud"])).toEqual({
          ok: true,
          value: { ...self, name: "lab", icon: "cloud" },
        });
        expect(heardOn(win.heard, "matter.onComputer")).toEqual([
          [{ ...self, name: "lab" }],
          [{ ...self, name: "lab", icon: "cloud" }],
        ]);
        expect(
          JSON.parse(yield* Effect.promise(() => readFile(join(home, "computer.json"), "utf8"))),
        ).toEqual({
          id: STUDIO.id,
          name: "lab",
          icon: "cloud",
        });

        // Desk connection is refused both.
        for (const [path, args] of [
          ["matter.computers.rename", ["nope"]],
          ["matter.computers.icon", ["laptop"]],
        ] as const)
          expect(yield* door.dispatch(desk, path, args)).toMatchObject({
            ok: false,
            failure: { code: "NOT_ALLOWED" },
          });
      }).pipe(Effect.provide(layer));
    }),
);

test.skipIf(process.platform === "win32")(
  "another computer renames and picks the icon of Studio through its paired socket, keeping them on Studio and telling Studio's own window",
  async () => {
    const studioHome = await homeOf(STUDIO);
    const macHome = await homeOf(MAC);
    const { server: studioServer } = await owners(studioHome);
    const studioRuntime = ManagedRuntime.make(studioServer);
    onTestFinished(() => studioRuntime.dispose());
    const studioDoor = await studioRuntime.runPromise(Effect.service(WindowDoor));

    const { server: macServer } = await owners(macHome, {
      reach: () => new URL(`http://127.0.0.1:${studioDoor.port}`),
    });
    const macRuntime = ManagedRuntime.make(macServer);
    onTestFinished(() => macRuntime.dispose());

    const yes: Approves = () => Effect.succeed(true);
    await studioRuntime.runPromise(Devices.use((devices) => devices.serve(true)));
    const link = await studioRuntime.runPromise(
      Devices.use((devices) => devices.link("terminal", yes)),
    );
    await macRuntime.runPromise(Computers.use((computers) => computers.add(link, CODE, null)));

    // Studio's own window connected to Studio's server.
    const studioScope = Effect.runSync(Scope.make());
    onTestFinished(() => Effect.runPromise(Scope.close(studioScope, Exit.void)));
    const studioWin = testSides();
    await studioRuntime.runPromise(
      Connections.use((connections) => connections.open("window", studioWin.sides)).pipe(
        Scope.provide(studioScope),
      ),
    );

    // Mac connects to Studio via a paired device ticket.
    const { door, ticket } = await macRuntime.runPromise(
      Computers.use((computers) => computers.ticket(STUDIO.id)),
    );
    const macSocket = holdSocket(`${door}?ticket=${ticket}&renderer=${__MATTER_BUILD__}`);
    const macClient = doorClient(macSocket, async () => undefined);
    onTestFinished(() => macSocket.socket.close());
    await macClient.snapshot;

    const picked = await macClient.call("matter.computers.icon", ["cloud"]);
    expect(picked).toEqual({ id: STUDIO.id, name: "studio", icon: "cloud", platform: PLATFORM });
    const renamed = await macClient.call("matter.computers.rename", ["workshop"]);
    expect(renamed).toEqual({ id: STUDIO.id, name: "workshop", icon: "cloud", platform: PLATFORM });

    // Studio's own window was told both changes.
    expect(heardOn(studioWin.heard, "matter.onComputer")).toEqual([
      [{ id: STUDIO.id, name: "studio", icon: "cloud", platform: PLATFORM }],
      [{ id: STUDIO.id, name: "workshop", icon: "cloud", platform: PLATFORM }],
    ]);
    // Persisted in Studio's computer.json.
    expect(JSON.parse(await readFile(join(studioHome, "computer.json"), "utf8"))).toEqual({
      id: STUDIO.id,
      name: "workshop",
      icon: "cloud",
    });
  },
);

it.live(
  "a quark's process and an MCP agent of another computer can neither rename nor change the icon",
  () =>
    Effect.gen(function* () {
      // A quark's process has only NativeRpcs, none of which touches computer identity.
      const nativeNames = Object.keys(NativeRpcs.requests);
      expect(nativeNames.some((name) => /computer|rename|icon/iu.test(name))).toBe(false);
      // Another computer's MCP agent tool allowlist excludes matter_computer_rename.
      expect(COMPUTER_TOOLS).not.toContain(MATTER_TOOLS.computerRename);

      const { send, device, origin, self } = yield* listening;
      const { cookie } = yield* device;
      const asDevice = { cookie, origin };
      for (const input of [
        { name: "hijacked" },
        { icon: "cloud" },
        { name: "x", icon: "laptop" },
      ]) {
        const answered = yield* Effect.promise(() =>
          send(
            "POST",
            COMPUTER_TOOL_PATH,
            asDevice,
            JSON.stringify({ build: __MATTER_BUILD__, tool: MATTER_TOOLS.computerRename, input }),
          ),
        );
        expect(answered.status).toBe(400);
      }
      // Unauthenticated request (as a quark process with no ticket/cookie) is refused by the door.
      expect((yield* Effect.promise(() => send("POST", COMPUTER_TOOL_PATH, {}, "{}"))).status).toBe(
        404,
      );
      expect(self.icon).toBe(detectedIcon(PLATFORM));
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);
