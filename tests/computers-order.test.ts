// The computers the page holds stay in the roster's order, the one place it
// is kept (`reachersAtom`): whichever answers first, and through a reconnect,
// so a tile, an agent's open and Settings' fallback land on the same computer
// after a resume. Real sockets at 127.0.0.1, one door per computer.
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, expect, test, vi } from "vitest";
import type { ReachedComputer } from "../src/contract/computers.ts";
import type { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import type { Connections as Held } from "../src/renderer/connections.ts";
import { factsAtom, reachersAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom, shellValues } from "../src/renderer/shell/registry.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { served } from "./served-door.ts";

const computers: ReachedComputer[] = ["attic", "mini", "studio"].map((name, at) => ({
  id: `00000000-0000-4000-8000-00000000003${at}`,
  name,
  origin: `https://${name}.example.ts.net:4000`,
}));
const [ATTIC, MINI] = computers as [ReachedComputer, ReachedComputer, ReachedComputer];

// The page shows and has the focus: its reach's life reads them, to the
// file's end, as its reaches end after the test that started them.
beforeEach(() => {
  vi.stubGlobal("document", {
    visibilityState: "visible",
    hasFocus: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {} });
});

/** Computer `computer`'s door, answering who it is. */
const doorOf = (computer: ReachedComputer) => {
  const door = makeDoor<Connections>(() => {});
  door.read(
    "matter.computer",
    Effect.succeed({ id: computer.id, name: computer.name, icon: "desktop" }),
  );
  door.answer("matter.presence", () => Effect.void);
  return served(door, undefined, undefined, false, { build: __MATTER_BUILD__ });
};

/** Once the page's connections hold as `holds` says. */
const until = (registry: AtomRegistry.AtomRegistry, holds: (held: Held) => boolean) =>
  new Promise<void>((done) => {
    const stop = registry.subscribe(
      connectionsAtom,
      (held) => {
        if (!holds(held)) return;
        queueMicrotask(() => stop());
        done();
      },
      { immediate: true },
    );
  });
/** The other computers the page holds, as it holds them. */
const others = (held: Held) => held.all.filter((each) => each !== held.here);
const order = (held: Held) => others(held).map(({ computer }) => computer.name);
const live = (held: Held) => others(held).filter(({ state }) => state.kind === "live").length;

test("three computers are held in the roster's order whichever answers first, and one that reconnects keeps its place", async () => {
  const doors = new Map<string, Awaited<ReturnType<typeof doorOf>>>();
  for (const computer of computers) doors.set(computer.id, await doorOf(computer));
  // The first on the roster answers last.
  let atticLets: () => void = () => {};
  const atticWaits = new Promise<void>((lets) => {
    atticLets = lets;
  });
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers }),
      ticket: async (id) => {
        if (id === ATTIC.id) await atticWaits;
        const given = doors.get(id)?.start();
        if (given?.kind !== "app") throw new Error("No door");
        return { door: given.door, ticket: given.ticket };
      },
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const stop = registry.mount(reachersAtom);
  await until(registry, (held) => live(held) === 2);
  atticLets();
  await until(registry, (held) => live(held) === 3);
  expect(order(registry.get(connectionsAtom))).toEqual(["attic", "mini", "studio"]);

  // The Mini goes away, and comes back over a new door: in its place throughout.
  await doors.get(MINI.id)?.close();
  await until(registry, (held) => live(held) === 2);
  expect(order(registry.get(connectionsAtom))).toEqual(["attic", "mini", "studio"]);
  doors.set(MINI.id, await doorOf(MINI));
  registry.get(factsAtom)[MINI.id]?.tryNow?.();
  await until(registry, (held) => live(held) === 3);
  expect(order(registry.get(connectionsAtom))).toEqual(["attic", "mini", "studio"]);
  stop();
});
