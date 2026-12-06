import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { expect, onTestFinished, test } from "vitest";
import { Devices } from "../src/door/devices.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { startHome } from "../src/home/home-format.ts";
import { matterLogFile } from "../src/home/matter-log-line.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { owners } from "./main-owners.ts";
import { yes } from "./pairing-fixture.ts";
import { NAME, served, tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** A home whose `tailscale` says the fixture's name, with nothing served yet. */
async function homeWithTailscale() {
  const home = await tempFolder("door-ports");
  startHome(home);
  await tailscaleIn(home);
  return home;
}

/** One start of the whole server on `home`, until it stops: where its door
 * listened, what Settings → Remote access was told, a link, and what `door.json` held. */
async function start(home: string) {
  const { server } = await owners(home);
  const runtime = ManagedRuntime.make(server);
  try {
    const { port } = await runtime.runPromise(WindowDoor);
    const reach = await runtime.runPromise(Devices.use((devices) => devices.reach));
    // A link's origin, or why none is made.
    const link = await runtime.runPromise(
      Effect.match(
        Devices.use((devices) => devices.link("terminal", yes)),
        { onSuccess: (made) => new URL(made).origin, onFailure: ({ code }) => code },
      ),
    );
    const kept = JSON.parse(await readFile(join(home, "door.json"), "utf8"));
    return { port, reach, link, kept };
  } finally {
    await runtime.dispose();
  }
}

/** A listener of this test's on `port`, as another program holds it, closed after the test. */
async function hold(port: number) {
  // It takes a connection and says nothing.
  const taken = new Set<Socket>();
  const holder = createServer((socket) => {
    taken.add(socket);
    socket.on("error", () => {}).on("close", () => taken.delete(socket));
  });
  holder.listen(port, "127.0.0.1");
  await once(holder, "listening");
  /** Closed, with what it took ended; once is enough. */
  const close = () =>
    new Promise<void>((done) => {
      for (const socket of taken) socket.destroy();
      if (holder.listening) holder.close(() => done());
      else done();
    });
  onTestFinished(close);
  return { close };
}

/** A free port below every range a system hands out on its own (Linux's
 * from 32768, macOS's from 49152): no other socket on a busy machine takes
 * it between two starts, as one the system picked can be. */
async function steadyPort() {
  for (let tries = 0; tries < 50; tries++) {
    const port = 20_000 + Math.floor(Math.random() * 12_000);
    const probe = createServer();
    const free = await new Promise<boolean>((done) => {
      probe.once("error", () => done(false));
      probe.listen(port, "127.0.0.1", () => done(true));
    });
    if (!free) continue;
    await new Promise<void>((done) => probe.close(() => done()));
    return port;
  }
  throw new Error("No free port below 32000");
}
/** The door kept at `door`, as a start that listened there keeps it. */
const keepDoor = (home: string, door: number, forward?: true) =>
  writeFile(join(home, "door.json"), JSON.stringify({ door, ...(forward ? { forward } : {}) }));

const serve = (address: number, door: number) =>
  `tailscale serve --bg --https=${address} http://127.0.0.1:${door}`;
/** On at `address`, with the command that turns it off. */
const on = (address: number) => ({
  kind: "address",
  address: `https://${NAME}:${address}`,
  command: `tailscale serve --https=${address} --set-path=/ off`,
});

const ADDRESS = ADDRESS_PORT;

test.skipIf(process.platform === "win32")(
  "the address is every Matter's one port; the door keeps its own; taken, the door moves, the address and the links stay, and every start after says to run the command until Serve forwards there",
  async () => {
    const home = await homeWithTailscale();

    const first = await start(home);
    const picked = first.port;
    expect(picked).not.toBe(ADDRESS);
    expect(first).toEqual({
      port: picked,
      reach: {
        kind: "command",
        address: `https://${NAME}:${ADDRESS}`,
        command: serve(ADDRESS, picked),
      },
      link: `https://${NAME}:${ADDRESS}`,
      kept: { door: picked },
    });

    // From here the door is kept at a port nothing else takes between
    // starts, as the first start kept its own.
    const door = await steadyPort();
    await keepDoor(home, door);
    // The person runs it: the next start listens where the door is kept, and says the address.
    await tailscaleIn(home, { serve: served(ADDRESS, door) });
    expect(await start(home)).toEqual({ ...first, port: door, reach: on(ADDRESS), kept: { door } });

    // Another program holds it: the door takes another and keeps it.
    const holder = await hold(door);
    const moved = await start(home);
    expect(moved.port).not.toBe(door);
    expect(moved).toEqual({
      port: moved.port,
      reach: {
        kind: "command",
        address: `https://${NAME}:${ADDRESS}`,
        command: serve(ADDRESS, moved.port),
      },
      link: `https://${NAME}:${ADDRESS}`,
      kept: { door: moved.port },
    });
    // Kept again at a steady port, as the move kept its own.
    const next = await steadyPort();
    await keepDoor(home, next);

    // The start after it, the program still there: it takes the connection
    // and says nothing, which is a program's, never nobody's, so its forward
    // is left and the page gets the way out.
    expect((await start(home)).reach).toMatchObject({ kind: "taken", command: expect.any(String) });

    // The start after it: Serve still sends the address to a door this home
    // no longer knows as its own (it moved two starts back), where nothing
    // answers now: nobody's, so it says the same, until Serve forwards to the
    // new port.
    await holder.close();
    expect(await start(home)).toEqual({
      ...moved,
      port: next,
      reach: { ...moved.reach, command: serve(ADDRESS, next) },
      kept: { door: next },
    });
    await tailscaleIn(home, { serve: served(ADDRESS, next) });
    expect((await start(home)).reach).toEqual(on(ADDRESS));
  },
  // Each read of a silent program's port waits out its 1.5 s.
  60_000,
);

test.skipIf(process.platform === "win32")(
  "a door.json that can't be read is replaced by the port the door takes",
  async () => {
    const home = await homeWithTailscale();
    await writeFile(join(home, "door.json"), "{ not json");
    const started = await start(home);
    expect(started.kept).toEqual({ door: started.port });
  },
);

/** A device paired at `origin`, as `devices.json` keeps one. */
const deviceAt = (origin: string, id: string) => ({
  id,
  name: "iPhone, Safari",
  // Used recently: one unused for 400 days goes as Matter starts.
  paired: Date.now(),
  origin,
  tokenHash: "a".repeat(64),
});
/** A computer added at `origin`, as `computers.json` keeps one. */
const computerAt = (origin: string) => ({
  id: "6f0c5b8e-2f43-4d55-9a83-0c1d2e3f4a5b",
  name: "Studio",
  origin,
  session: "s".repeat(43),
});
const read = async (home: string, file: string) =>
  JSON.parse(await readFile(join(home, file), "utf8"));

test.skipIf(process.platform === "win32")(
  "a door.json keeping another address port is refused as unreadable and replaced, leaving paired devices and computers untouched",
  async () => {
    const home = await homeWithTailscale();
    const device = deviceAt(`https://${NAME}:51234`, "0b9d4c1e-7a2f-4e8b-9c3d-5f6a7b8c9d0e");
    const computer = computerAt("https://studio.example.ts.net:40000");
    await writeFile(join(home, "door.json"), JSON.stringify({ address: 51234, door: 51235 }));
    await writeFile(join(home, "devices.json"), JSON.stringify({ devices: [device] }));
    await writeFile(join(home, "computers.json"), JSON.stringify({ computers: [computer] }));

    const started = await start(home);
    expect(started.kept).toEqual({ door: started.port });
    expect(started.link).toBe(`https://${NAME}:${ADDRESS}`);
    expect(await read(home, "devices.json")).toEqual({ devices: [device] });
    expect(await read(home, "computers.json")).toEqual({ computers: [computer] });
    expect(await readFile(matterLogFile(home), "utf8")).toContain("door.json couldn't be read");
  },
);

test.skipIf(process.platform === "win32")(
  "a door.json carrying the removed address field is refused as unreadable and replaced without it",
  async () => {
    const home = await homeWithTailscale();
    await writeFile(join(home, "door.json"), JSON.stringify({ address: ADDRESS, door: 51235 }));
    const started = await start(home);
    expect(started.kept).toEqual({ door: started.port });
    expect(await readFile(matterLogFile(home), "utf8")).toContain("door.json couldn't be read");
  },
);

test.skipIf(process.platform === "win32")(
  "a start whose door moved keeps the Remote access switch with the new port, so its forward follows",
  async () => {
    const home = await homeWithTailscale();
    const picked = await steadyPort();
    await keepDoor(home, picked, true);
    await hold(picked);
    const moved = await start(home);
    expect(moved.port).not.toBe(picked);
    expect(moved.kept).toEqual({ door: moved.port, forward: true });
  },
);
