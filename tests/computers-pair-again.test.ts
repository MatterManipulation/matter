import { copyFile, readFile, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { expect, onTestFinished, test } from "vitest";
import { type Approves, Devices } from "../src/door/devices.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { PLATFORM, ThisComputer } from "../src/home/computer.ts";
import { startHome } from "../src/home/home-format.ts";
import { matterLogFile } from "../src/home/matter-log-line.ts";
import { detectedIcon } from "../src/sdk/computer-icons.ts";
import { Computers } from "../src/server/computers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { NAME, tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** The door's ports, kept in the home: the address with them. */
const DOOR_PORTS = "door.json";
const STUDIO = { id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e", name: "studio" };
const MAC = { id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" };

async function homeOf(self: { id: string; name: string }) {
  const home = await tempFolder(`pair-again-${self.name}`);
  startHome(home);
  await tailscaleIn(home);
  await writeFile(join(home, "computer.json"), JSON.stringify(self));
  return home;
}

async function started(home: string, reach?: (origin: string) => URL) {
  const { server } = await owners(home, reach ? { reach } : {});
  const runtime = ManagedRuntime.make(server);
  onTestFinished(() => runtime.dispose());
  // A device comes in only while this computer's Remote access is on.
  await runtime.runPromise(Devices.use((devices) => devices.serve(true)));
  const run = <A, E>(
    effect: Effect.Effect<A, E, Devices | Computers | ThisComputer | Confirmations>,
  ) => runtime.runPromise(effect);
  const { port } = await runtime.runPromise(Effect.service(WindowDoor));
  return { run, port, stop: () => runtime.dispose() };
}

/** The Mac, which added the Studio by a link the Studio made. */
async function paired() {
  const studioHome = await homeOf(STUDIO);
  const macHome = await homeOf(MAC);
  const studio = await started(studioHome);
  const mac = await started(macHome, () => new URL(`http://127.0.0.1:${studio.port}`));
  const yes: Approves = () => Effect.succeed(true);
  const link = () => studio.run(Devices.use((devices) => devices.link("terminal", yes)));
  const kept = async () =>
    JSON.parse(await readFile(join(macHome, "computers.json"), "utf8")).computers as {
      id: string;
      session: string;
    }[];
  const first = await link();
  await mac.run(Computers.use((computers) => computers.add(first, CODE, null)));
  return { studio, mac, link, kept, studioHome };
}

test.skipIf(process.platform === "win32")(
  "a link of a computer that still lets this one in connects it again: its one row, its kept session, told anew, and the link unused",
  async () => {
    const { mac, link, kept } = await paired();
    const before = await kept();
    const fresh = await link();
    // Its row is told anew, as its page's reach hears it, and starts afresh.
    const { added, told } = await mac.run(
      Effect.scoped(
        Effect.gen(function* () {
          const computers = yield* Computers;
          const heard: unknown[] = [];
          yield* computers.heard((view) => heard.push(view));
          return { added: yield* computers.add(fresh, CODE, null), told: heard };
        }),
      ),
    );
    expect(added).toMatchObject({ id: STUDIO.id, name: STUDIO.name });
    expect(told).toEqual([{ ok: true, computers: [added] }]);
    expect(await kept()).toEqual(before);
    const view = await mac.run(Computers.use((computers) => computers.view));
    expect(view).toEqual({ ok: true, computers: [added] });
    // Still let in: a ticket is still bought with the session kept.
    const { ticket } = await mac.run(Computers.use((computers) => computers.ticket(STUDIO.id)));
    expect(ticket).toMatch(/\S/);
  },
);

test.skipIf(process.platform === "win32")(
  "a gateway's answer at the other computer's address, a 404 that isn't its own word or a 502, 503 or 504, as Tailscale answers in front of a Matter that quit, is not reachable, never unpaired; back, it lets this one in",
  async () => {
    const studioHome = await homeOf(STUDIO);
    const macHome = await homeOf(MAC);
    const studio = await started(studioHome);
    let at = `http://127.0.0.1:${studio.port}`;
    const mac = await started(macHome, () => new URL(at));
    const yes: Approves = () => Effect.succeed(true);
    const first = await studio.run(Devices.use((devices) => devices.link("terminal", yes)));
    await mac.run(Computers.use((computers) => computers.add(first, CODE, null)));
    // What answers at its address while its forward goes, with no word of Matter's.
    let status = 404;
    const gateway = createServer((_request, response) => response.writeHead(status).end());
    await new Promise<void>((listening) => gateway.listen(0, "127.0.0.1", listening));
    onTestFinished(() => new Promise<void>((closed) => gateway.close(() => closed())));
    at = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    for (status of [404, 502, 503, 504]) {
      expect(
        await mac.run(Effect.flip(Computers.use((computers) => computers.ticket(STUDIO.id)))),
        `${status}`,
      ).toMatchObject({ code: "COMPUTER_UNREACHABLE" });
      // Its standing for agents says the same.
      const listed = await mac.run(Computers.use((computers) => computers.standings));
      expect(listed.map(({ standing }) => standing.kind)).toEqual(["unreachable"]);
    }
    // Back: the session kept still lets this one in.
    at = `http://127.0.0.1:${studio.port}`;
    const { ticket } = await mac.run(Computers.use((computers) => computers.ticket(STUDIO.id)));
    expect(ticket).toMatch(/\S/);
  },
);

test.skipIf(process.platform === "win32")(
  "once the other computer ended this one, its new link pairs it again in the same row, with a new session that buys tickets",
  async () => {
    const { studio, mac, link, kept } = await paired();
    const [before] = await kept();
    const devices = await studio.run(Devices.use((each) => each.view));
    if (!devices.ok) throw new Error("The Studio can't read its devices");
    await studio.run(Devices.use((each) => each.unpair(devices.devices[0]?.id ?? "")));
    expect(
      await mac.run(Effect.flip(Computers.use((computers) => computers.ticket(STUDIO.id)))),
    ).toMatchObject({ code: "COMPUTER_UNPAIRED" });

    const fresh = await link();
    const added = await mac.run(Computers.use((computers) => computers.add(fresh, CODE, null)));
    expect(added.id).toBe(STUDIO.id);
    const after = await kept();
    expect(after.map(({ id }) => id)).toEqual([STUDIO.id]);
    expect(after[0]?.session).not.toBe(before?.session);
    const view = await mac.run(Computers.use((computers) => computers.view));
    expect(view).toEqual({ ok: true, computers: [added] });
    const { ticket } = await mac.run(Computers.use((computers) => computers.ticket(STUDIO.id)));
    expect(ticket).toMatch(/\S/);
  },
);

test.skipIf(process.platform === "win32")(
  "the name a person gives a computer is kept in its home, refused empty, and taken by a computer that reaches it the next time it asks who answers",
  async () => {
    const { studio, mac, studioHome } = await paired();
    const renamed = await studio.run(
      ThisComputer.use((self) => self.change({ name: "  Big Tower  " })),
    );
    expect(renamed).toEqual({
      id: STUDIO.id,
      name: "Big Tower",
      icon: detectedIcon(PLATFORM),
      platform: `${process.platform}-${process.arch}`,
    });
    expect(
      await studio.run(Effect.flip(ThisComputer.use((self) => self.change({ name: "   " })))),
    ).toMatchObject({ code: "COMPUTER_NAME_EMPTY" });
    expect(await studio.run(ThisComputer.use((self) => self.now))).toEqual(renamed);
    // Its record keeps who it is, never its system.
    expect(JSON.parse(await readFile(join(studioHome, "computer.json"), "utf8"))).toEqual({
      id: STUDIO.id,
      name: "Big Tower",
    });
    // The Mac still knows the old name until it asks: a socket's ticket asks.
    const before = await mac.run(Computers.use((computers) => computers.view));
    expect(before.ok && before.computers[0]?.name).toBe(STUDIO.name);
    await mac.run(Computers.use((computers) => computers.ticket(STUDIO.id)));
    const after = await mac.run(Computers.use((computers) => computers.view));
    expect(after.ok && after.computers[0]?.name).toBe("Big Tower");
    // Its icon travels as its name does: picked there, kept here at the next ask.
    await studio.run(ThisComputer.use((self) => self.change({ icon: "mac-studio" })));
    await mac.run(Computers.use((computers) => computers.ticket(STUDIO.id)));
    const picked = await mac.run(Computers.use((computers) => computers.view));
    expect(picked.ok && picked.computers[0]?.icon).toBe("mac-studio");
  },
);

test.skipIf(process.platform === "win32")(
  "once the other computer's Matter starts again from a new home at the same address, its new link replaces the ended row, and that computer can be paired again after it ends this one too",
  async () => {
    const STUDIO_ANEW = { id: "3c2b1a09-8f7e-4d6c-9b5a-4f3e2d1c0b9a", name: "studio anew" };
    const studioHome = await homeOf(STUDIO);
    const macHome = await homeOf(MAC);
    let studio = await started(studioHome);
    const mac = await started(macHome, () => new URL(`http://127.0.0.1:${studio.port}`));
    const yes: Approves = () => Effect.succeed(true);
    const link = () => studio.run(Devices.use((devices) => devices.link("terminal", yes)));
    const first = await link();
    await mac.run(Computers.use((computers) => computers.add(first, CODE, null)));
    const rows = async () => {
      const view = await mac.run(Computers.use((computers) => computers.view));
      return view.ok ? view.computers.map(({ id, name }) => ({ id, name })) : [];
    };

    // Its Matter starts again from a new home, at the same address (Serve's
    // forward, kept with the door's ports): another computer.
    await studio.stop();
    const anewHome = await homeOf(STUDIO_ANEW);
    await copyFile(join(studioHome, DOOR_PORTS), join(anewHome, DOOR_PORTS));
    studio = await started(anewHome);
    expect(
      await mac.run(Effect.flip(Computers.use((computers) => computers.ticket(STUDIO.id)))),
    ).toMatchObject({ code: "COMPUTER_UNPAIRED" });
    const anew = await link();
    const added = await mac.run(Computers.use((computers) => computers.add(anew, CODE, null)));
    expect(added.id).toBe(STUDIO_ANEW.id);
    expect(await rows()).toEqual([STUDIO_ANEW]);

    // It ends this one in its Remote access, and its next link pairs it again in that row.
    const devices = await studio.run(Devices.use((each) => each.view));
    if (!devices.ok) throw new Error("The new Studio can't read its devices");
    await studio.run(Devices.use((each) => each.unpair(devices.devices[0]?.id ?? "")));
    const again = await link();
    await mac.run(Computers.use((computers) => computers.add(again, CODE, null)));
    expect(await rows()).toEqual([STUDIO_ANEW]);
    const { ticket } = await mac.run(
      Computers.use((computers) => computers.ticket(STUDIO_ANEW.id)),
    );
    expect(ticket).toMatch(/\S/);
  },
);

test.skipIf(process.platform === "win32")(
  "Pair again is its row's: a link of another computer, added here or not, says whose it is and changes nothing; its own computer's pairs it again",
  async () => {
    const MINI = { id: "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d", name: "mini" };
    const TOWER = { id: "7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928", name: "tower" };
    // Each computer by its own name, as every Matter's address is at one
    // port: its link names it so (one test process reads one Tailscale name).
    const doors = new Map<string, number>();
    const byName = (origin: string) =>
      new URL(`http://127.0.0.1:${doors.get(new URL(origin).hostname.split(".")[0] ?? "")}`);
    const yes: Approves = () => Effect.succeed(true);
    const studio = await started(await homeOf(STUDIO));
    const mini = await started(await homeOf(MINI));
    const tower = await started(await homeOf(TOWER));
    const names = new Map([
      [studio, "studio"],
      [mini, "mini"],
      [tower, "tower"],
    ]);
    for (const [at, name] of names) doors.set(name, at.port);
    const macHome = await homeOf(MAC);
    const mac = await started(macHome, byName);
    const linkOf = async (at: typeof studio) =>
      (await at.run(Devices.use((devices) => devices.link("terminal", yes)))).replace(
        NAME,
        `${names.get(at)}.example.ts.net`,
      );
    const add = (link: string, pairs: string | null) =>
      mac.run(Computers.use((computers) => computers.add(link, CODE, null, pairs)));
    await add(await linkOf(studio), null);
    await add(await linkOf(mini), null);
    const kept = () => readFile(join(macHome, "computers.json"), "utf8");
    // The Studio ends the Mac: its row reads Pair again.
    const studioDevices = await studio.run(Devices.use((each) => each.view));
    if (!studioDevices.ok) throw new Error("The Studio can't read its devices");
    await studio.run(Devices.use((each) => each.unpair(studioDevices.devices[0]?.id ?? "")));
    const before = await kept();

    // The Mini's link, in the Studio's row: refused before the Mini is asked.
    const miniLink = await linkOf(mini);
    expect(
      await mac.run(Effect.flip(Computers.use((c) => c.add(miniLink, CODE, null, STUDIO.id)))),
    ).toMatchObject({
      code: "COMPUTER_LINK_OF_ANOTHER",
      message: "That link is mini's, not studio's.",
    });
    const miniDevices = await mini.run(Devices.use((each) => each.view));
    expect(miniDevices.ok && miniDevices.devices.length).toBe(1);
    // A computer not added here: refused once it says who it is, nothing kept.
    const towerLink = await linkOf(tower);
    expect(
      await mac.run(Effect.flip(Computers.use((c) => c.add(towerLink, CODE, null, STUDIO.id)))),
    ).toMatchObject({
      code: "COMPUTER_LINK_OF_ANOTHER",
      message: "That link is tower's, not studio's.",
    });
    expect(await kept()).toBe(before);
    expect(await mac.run(Effect.flip(Computers.use((c) => c.ticket(STUDIO.id))))).toMatchObject({
      code: "COMPUTER_UNPAIRED",
    });

    // The Studio's own link pairs it again, in its row.
    const added = await add(await linkOf(studio), STUDIO.id);
    expect(added.id).toBe(STUDIO.id);
    const { ticket } = await mac.run(Computers.use((computers) => computers.ticket(STUDIO.id)));
    expect(ticket).toMatch(/\S/);
  },
);

test.skipIf(process.platform === "win32")(
  "Allow access, for a computer added here, has it add this one back with a link nobody sees: no card on either side, and no log line holds the link",
  async () => {
    const studioHome = await homeOf(STUDIO);
    const macHome = await homeOf(MAC);
    let macDoor = 0;
    const studio = await started(studioHome, () => new URL(`http://127.0.0.1:${macDoor}`));
    const mac = await started(macHome, () => new URL(`http://127.0.0.1:${studio.port}`));
    macDoor = mac.port;
    const yes: Approves = () => Effect.succeed(true);
    const link = await studio.run(Devices.use((devices) => devices.link("terminal", yes)));
    await mac.run(Computers.use((computers) => computers.add(link, CODE, null)));
    const letIn = (devices: readonly { computer?: string }[]) =>
      devices.filter(({ computer }) => computer === STUDIO.id).length;
    const macDevices = () =>
      mac.run(Devices.use((devices) => devices.view)).then((view) => (view.ok ? view.devices : []));
    expect(letIn(await macDevices())).toBe(0);

    await mac.run(Computers.use((computers) => computers.letIn(STUDIO.id)));
    // The Studio added the Mac, and the Mac lets the Studio in: both ways.
    const studioKept = JSON.parse(await readFile(join(studioHome, "computers.json"), "utf8"));
    expect(studioKept.computers).toMatchObject([{ id: MAC.id, name: MAC.name }]);
    expect(letIn(await macDevices())).toBe(1);
    expect(await mac.run(Confirmations.use((cards) => cards.snapshot))).toEqual([]);
    expect(await studio.run(Confirmations.use((cards) => cards.snapshot))).toEqual([]);
    // The Studio's own session there opens: it is let in.
    const { ticket } = await studio.run(Computers.use((computers) => computers.ticket(MAC.id)));
    expect(ticket).toMatch(/\S/);
    // Calling Allow access again while already paired succeeds without duplicating devices.
    await mac.run(Computers.use((computers) => computers.letIn(STUDIO.id)));
    expect(letIn(await macDevices())).toBe(1);

    await studio.stop();
    await mac.stop();
    for (const home of [studioHome, macHome]) {
      const log = await readFile(matterLogFile(home), "utf8").catch(() => "");
      // Its log has the start's lines, and nothing of the link.
      expect(log).toMatch(/\S/);
      expect(log).not.toMatch(/pair#|"link"/);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "the link handed to a computer added here lets in a post naming that computer's ID and no other, is dead once its call ends, and leaves a page's link alone",
  async () => {
    const macHome = await homeOf(MAC);
    const TOWER_ID = "7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928";
    const kept = {
      id: STUDIO.id,
      name: STUDIO.name,
      origin: "https://studio.example.ts.net:7345",
      session: "s".repeat(43),
    };
    await writeFile(join(macHome, "computers.json"), JSON.stringify({ computers: [kept] }));
    /** The ID the Studio here names itself by as it posts the link back, or
     * `keeps`: it keeps the link, posts nothing and fails. */
    let names: string | "keeps" = TOWER_ID;
    let macDoor = 0;
    let keptLink = "";
    const said: number[] = [];
    /** `link` posted back to the Mac's pairing path, naming `id`, as Serve hands it on. */
    const postBack = async (link: string, id: string) => {
      const at = new URL(link);
      const body = new URLSearchParams({
        token: at.hash.slice(1),
        code: CODE,
        name: "Matter on studio",
        computer: id,
      }).toString();
      // As Serve hands it on: to the Mac's own host, from its origin.
      const status = await new Promise<number>((answered, failed) => {
        const sent = httpRequest(
          {
            host: "127.0.0.1",
            port: macDoor,
            method: "POST",
            path: "/pair",
            headers: {
              origin: at.origin,
              host: at.host,
              "content-type": "application/x-www-form-urlencoded",
            },
          },
          (answer) => {
            answer.resume();
            answered(answer.statusCode ?? 0);
          },
        );
        sent.on("error", failed);
        sent.end(body);
      });
      return status;
    };
    // The Studio, as the Mac reaches it: who it is, and an add-back it posts
    // to the Mac's pairing path itself, naming `names`.
    const studio = createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", async () => {
        if (request.method === "GET")
          return response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ id: STUDIO.id, name: STUDIO.name, build: __MATTER_BUILD__ }));
        const { link } = JSON.parse(Buffer.concat(parts).toString()) as { link: string };
        if (names === "keeps") {
          keptLink = link;
          return response.writeHead(500).end();
        }
        const status = await postBack(link, names);
        said.push(status);
        response.writeHead(status === 204 ? 204 : 500).end();
      });
    });
    await new Promise<void>((listening) => studio.listen(0, "127.0.0.1", listening));
    onTestFinished(() => new Promise<void>((done) => studio.close(() => done())));
    const studioAt = `http://127.0.0.1:${(studio.address() as AddressInfo).port}`;
    const mac = await started(macHome, () => new URL(studioAt));
    macDoor = mac.port;
    const letIn = () => mac.run(Effect.flip(Computers.use((c) => c.letIn(STUDIO.id))));

    // Naming another computer: refused, and nothing let in.
    expect(await letIn()).toMatchObject({ code: "COMPUTER_LET_IN_FAILED" });
    expect(said).toEqual([403]);
    const view = await mac.run(Devices.use((devices) => devices.view));
    expect(view.ok && view.devices).toEqual([]);
    // Failed with its link unused: the link is dead at once, not for five minutes.
    names = "keeps";
    expect(await letIn()).toMatchObject({ code: "COMPUTER_LET_IN_FAILED" });
    expect(await postBack(keptLink, STUDIO.id)).toBe(403);
    // A page's link is its own: the way back neither replaces nor ends it.
    const yes: Approves = () => Effect.succeed(true);
    const page = new URL(await mac.run(Devices.use((devices) => devices.link("terminal", yes))));
    // Naming itself: let in.
    names = STUDIO.id;
    await mac.run(Computers.use((c) => c.letIn(STUDIO.id)));
    expect(said).toEqual([403, 204]);
    expect(
      await mac.run(Devices.use((devices) => Effect.succeed(devices.isLink(page.hash.slice(1))))),
    ).toBe(true);
  },
);

test.skipIf(process.platform === "win32")(
  "an add-back adds only the computer whose session asks: a link of a third computer is refused, and nothing of it is kept",
  async () => {
    const TOWER = { id: "7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928", name: "tower" };
    // Each computer by its own name, as every Matter's address is at one port.
    const doors = new Map<string, number>();
    const byName = (origin: string) =>
      new URL(`http://127.0.0.1:${doors.get(new URL(origin).hostname.split(".")[0] ?? "")}`);
    const yes: Approves = () => Effect.succeed(true);
    const studioHome = await homeOf(STUDIO);
    const macHome = await homeOf(MAC);
    const studio = await started(studioHome, byName);
    const tower = await started(await homeOf(TOWER), byName);
    const mac = await started(macHome, byName);
    for (const [at, name] of [
      [studio, "studio"],
      [tower, "tower"],
      [mac, "mac"],
    ] as const)
      doors.set(name, at.port);
    const linkOf = async (at: typeof studio, name: string) =>
      (await at.run(Devices.use((devices) => devices.link("terminal", yes)))).replace(
        NAME,
        `${name}.example.ts.net`,
      );
    // The Mac added the Studio: the Studio lets it in, as a computer that says the Mac's ID.
    const studioLink = await linkOf(studio, "studio");
    await mac.run(Computers.use((c) => c.add(studioLink, CODE, null)));
    const [kept] = JSON.parse(await readFile(join(macHome, "computers.json"), "utf8"))
      .computers as { origin: string; session: string }[];
    if (!kept) throw new Error("The Mac kept no session");
    // Its session there hands the Studio the Tower's link.
    const towerLink = await linkOf(tower, "tower");
    const at = new URL(kept.origin);
    const status = await new Promise<number>((answered, failed) => {
      const sent = httpRequest(
        {
          host: "127.0.0.1",
          port: studio.port,
          method: "POST",
          path: "/computer/add-back",
          headers: {
            origin: kept.origin,
            host: at.host,
            cookie: `${sessionCookieName(Number(at.port))}=${kept.session}`,
            "content-type": "application/json",
          },
        },
        (answer) => {
          answer.resume();
          answered(answer.statusCode ?? 0);
        },
      );
      sent.on("error", failed);
      sent.end(JSON.stringify({ link: towerLink }));
    });
    expect(status).toBe(500);
    const studioKept = await readFile(join(studioHome, "computers.json"), "utf8").catch(() => "");
    expect(studioKept).not.toContain(TOWER.id);
  },
);
