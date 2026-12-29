// A state read everywhere, over two computers' doors served at 127.0.0.1, as
// a window's page reaches each (`reach`): each computer's run is followed
// once however many read it (the list, a second list, a row under `On`), and
// their IDs, which collide, stay each computer's.

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, onTestFinished, test } from "vitest";
import type { Computer } from "../src/contract/computers.ts";
import { Connection } from "../src/door/connection.ts";
import type { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import type { Connection as PageConnection } from "../src/renderer/connections.ts";
import { windowPort } from "../src/renderer/window-port.ts";
import { defineService } from "../src/sdk/service.ts";
import { atomOf, registryOf } from "../src/sdk/window/atoms.ts";
import { everywhereOf } from "../src/sdk/window/everywhere.tsx";
import { reached } from "./reached-door.ts";
import { served } from "./served-door.ts";

const Item = Schema.Struct({ id: Schema.String, title: Schema.String });
const items = defineService("items", { items: Schema.Array(Item) });

/** A computer's door on loopback, whose Board's `items` are `listed`, and
 * the page's connection to it: each watch asked is counted, and answered
 * with its first frame. */
async function computerOf(computer: Computer, listed: readonly unknown[]) {
  const watched: string[] = [];
  const door = makeDoor<Connections>(() => {});
  door.read("matter.computer", Effect.succeed(computer));
  door.answer("matter.presence", () => Effect.void);
  door.answer("matter.unwatch", () => Effect.void);
  door.answer("matter.watch", (quarkId, _service, member, watch) =>
    Effect.gen(function* () {
      watched.push(member);
      const connection = yield* Connection;
      connection.push("matter.subscribeServices", {
        quarkId,
        watch,
        frame: { seq: 0, value: listed },
      });
      return { ok: true } as const;
    }),
  );
  const there = await served(door);
  const connection = await new Promise<PageConnection>(
    (connected) =>
      void reached(
        computer,
        () => there,
        (now) => now && connected(now),
      ),
  );
  const port = windowPort(connection.matter, "board", 1, () => {});
  onTestFinished(() => port.dispose());
  return { watched, peer: { on: computer.id, name: computer.name, icon: computer.icon, port } };
}

test("each computer's state is followed once however many read it everywhere, and its IDs stay its own", async () => {
  const mac = await computerOf(
    { id: "00000000-0000-4000-8000-0000000000bb", name: "mac", icon: "desktop" },
    [{ id: "i1", title: "Mac plan" }],
  );
  const studio = await computerOf(
    { id: "00000000-0000-4000-8000-0000000000aa", name: "studio", icon: "server" },
    [{ id: "i1", title: "Studio plan" }],
  );
  // The window is the Mac's.
  const peers = [
    { ...mac.peer, own: true },
    { ...studio.peer, own: false },
  ];
  const list = everywhereOf(peers, items.items);
  const again = everywhereOf(peers, items.items);
  const both = new Promise<void>((resolve) => {
    const heard = () => {
      if (list.get().every(({ read }) => read.state === "ready")) resolve();
    };
    onTestFinished(list.subscribe(heard));
    heard();
  });
  onTestFinished(again.subscribe(() => {}));
  // A row of the Studio's, drawn under `On`, reads that run's own registry.
  onTestFinished(registryOf(studio.peer.port).subscribe(atomOf(items.items), () => {}));
  await both;
  expect(list.get()).toEqual([
    {
      on: mac.peer.on,
      name: "mac",
      icon: "desktop",
      own: true,
      read: { state: "ready", value: [{ id: "i1", title: "Mac plan" }] },
    },
    {
      on: studio.peer.on,
      name: "studio",
      icon: "server",
      own: false,
      read: { state: "ready", value: [{ id: "i1", title: "Studio plan" }] },
    },
  ]);
  expect(again.get()).toEqual(list.get());
  expect(mac.watched).toEqual(["items"]);
  expect(studio.watched).toEqual(["items"]);
});
