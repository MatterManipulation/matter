// This computer's device on each computer it added goes by this computer's
// name (`reachersAtom`): as the page connects there, and as the person
// renames this one, so that computer's Remote access, cards and log say the
// name its person gave it. Real sockets at 127.0.0.1, a door per computer.
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, expect, test, vi } from "vitest";
import type { Computer, ReachedComputer } from "../src/contract/computers.ts";
import type { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { ownNameAtom, reachersAtom } from "../src/renderer/shell/computers.ts";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { served } from "./served-door.ts";

const STUDIO: ReachedComputer = {
  id: "00000000-0000-4000-8000-000000000041",
  name: "studio",
  origin: "https://studio.example.ts.net:4000",
};
/** This computer's device there, as that computer knows it. */
const DEVICE = "00000000-0000-4000-8000-000000000042";

// The page shows and has the focus, for its reach's life.
beforeEach(() => {
  vi.stubGlobal("document", {
    visibilityState: "visible",
    hasFocus: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {} });
});

test("this computer's device on another goes by this computer's name, as the page connects there and as the person renames this one", async () => {
  const renames: (readonly [string, string])[] = [];
  let heard: () => void = () => {};
  const renamed = () => new Promise<void>((done) => (heard = done));
  const door = makeDoor<Connections>(() => {});
  door.read(
    "matter.computer",
    Effect.succeed({ id: STUDIO.id, name: STUDIO.name, icon: "desktop" }),
  );
  door.read("matter.devices.here", Effect.succeed(DEVICE));
  door.answer("matter.presence", () => Effect.void);
  door.answer("matter.devices.rename", (id, name) =>
    Effect.sync(() => {
      renames.push([id, name]);
      heard();
    }),
  );
  const studio = await served(door, undefined, undefined, false, { build: __MATTER_BUILD__ });
  let renameHere: (computer: Computer) => void = () => {};
  const bridge = desktopBridge({
    onComputer: (listener: (computer: Computer) => void) => {
      renameHere = listener;
      return () => {};
    },
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      ticket: async () => {
        const given = studio.start();
        if (given.kind !== "app") throw new Error("No door");
        return { door: given.door, ticket: given.ticket };
      },
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const connected = renamed();
  const stopNames = registry.mount(ownNameAtom);
  const stopReach = registry.mount(reachersAtom);
  await connected;
  expect(renames).toEqual([[DEVICE, "Matter on computer"]]);

  const again = renamed();
  renameHere({ id: bridge.computer.id, name: "alpha", icon: "desktop" });
  await again;
  expect(renames).toEqual([
    [DEVICE, "Matter on computer"],
    [DEVICE, "Matter on alpha"],
  ]);
  stopReach();
  stopNames();
});
