import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import { expect, onTestFinished, test } from "vitest";
import { doorClient } from "../src/contract/door-client.ts";
import { holdSocket, UNPAIRED_CLOSE } from "../src/contract/start.ts";
import { type Approves, Devices, type PairingAsked } from "../src/door/devices.ts";
import { StartSecret } from "../src/door/start-secret.ts";
import { PLATFORM } from "../src/home/computer.ts";
import { startHome } from "../src/home/home-format.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { detectedIcon } from "../src/sdk/computer-icons.ts";
import { fileUrl } from "../src/sdk/disk.ts";
import { Computers } from "../src/server/computers.ts";
import { ServedPackages } from "../src/server/served-packages.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const STUDIO = { id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e", name: "studio" };
const MAC = { id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" };

/** A home of a computer `self`, whose `tailscale` says the fixture's name. */
async function homeOf(self: { id: string; name: string }) {
  const home = await tempFolder(`computers-${self.name}`);
  startHome(home);
  await tailscaleIn(home);
  await writeFile(join(home, "computer.json"), JSON.stringify(self));
  return home;
}

/** The whole server on `home`, until the test ends, reaching another
 * computer's origin at `reach`'s. */
async function started(home: string, reach?: (origin: string) => URL) {
  const { server } = await owners(home, reach ? { reach } : {});
  const runtime = ManagedRuntime.make(server);
  onTestFinished(() => runtime.dispose());
  const run = <A, E>(
    effect: Effect.Effect<A, E, Devices | Computers | StartSecret | ServedPackages>,
  ) => runtime.runPromise(effect);
  const { port } = await runtime.runPromise(Effect.service(WindowDoor));
  return { run, port };
}

/** One GET of the listener at `port`, as the shell sends it. */
const got = (port: number, path: string, headers: Record<string, string>) =>
  new Promise<{ status: number; type?: string; cors?: string; body: Buffer }>(
    (answered, failed) => {
      request({ host: "127.0.0.1", port, path, headers }, (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => parts.push(part));
        response.on("end", () =>
          answered({
            status: response.statusCode ?? 0,
            ...(response.headers["content-type"] ? { type: response.headers["content-type"] } : {}),
            ...(response.headers["access-control-allow-origin"]
              ? { cors: response.headers["access-control-allow-origin"] }
              : {}),
            body: Buffer.concat(parts),
          }),
        );
      })
        .on("error", failed)
        .end();
    },
  );

test.skipIf(process.platform === "win32")(
  "the Mac pairs with the Studio through its routes, opens its socket by a ticket as that device, reads its files through its own server, and is shut out once the Studio unpairs it",
  async () => {
    const studioHome = await homeOf(STUDIO);
    const macHome = await homeOf(MAC);
    const studio = await started(studioHome);
    // The Studio's address on the tailnet is its door on loopback, here.
    const mac = await started(macHome, () => new URL(`http://127.0.0.1:${studio.port}`));

    // The person makes a link on the Studio and gives it to the Mac's app;
    // the Studio's card shows the Mac's name and the code the Mac shows.
    const asked: PairingAsked[] = [];
    const yes: Approves = (ask) => Effect.sync(() => asked.push(ask)).pipe(Effect.as(true));
    // A computer comes in only while the Studio's Remote access is on.
    await studio.run(Devices.use((devices) => devices.serve(true)));
    const link = await studio.run(Devices.use((devices) => devices.link("terminal", yes)));
    const added = await mac.run(Computers.use((computers) => computers.add(link, CODE, null)));
    expect(added).toEqual({
      ...STUDIO,
      icon: detectedIcon(PLATFORM),
      origin: new URL(link).origin,
    });
    expect(asked).toEqual([{ name: "Matter on mac", code: CODE, computer: MAC.id }]);
    const device = await studio.run(Devices.use((devices) => devices.view));
    if (!device.ok) throw new Error("The Studio can't read its devices");
    expect(device.devices.map(({ name, computer }) => ({ name, computer }))).toEqual([
      { name: "Matter on mac", computer: MAC.id },
    ]);

    // The session is kept, 0600, and nowhere else: not in the view.
    const kept = JSON.parse(await readFile(join(macHome, "computers.json"), "utf8"));
    const session: string = kept.computers[0].session;
    expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await stat(join(macHome, "computers.json"))).mode & 0o777).toBe(0o600);
    const view = await mac.run(Computers.use((computers) => computers.view));
    expect(view).toEqual({ ok: true, computers: [added] });

    // A ticket opens the Studio's socket as that device, whatever its Origin,
    // and its first frame says who the Studio is.
    const { door, ticket } = await mac.run(
      Computers.use((computers) => computers.ticket(STUDIO.id)),
    );
    expect(door).toBe(`ws://127.0.0.1:${studio.port}/`);
    const socket = holdSocket(`${door}?ticket=${ticket}&renderer=${__MATTER_BUILD__}`);
    const client = doorClient(socket, async () => undefined);
    const { reads } = await client.snapshot;
    expect(reads["matter.computer"]).toEqual({
      ...STUDIO,
      icon: detectedIcon(PLATFORM),
      platform: PLATFORM,
    });
    expect(reads["matter.devices.here"]).toBe(device.devices[0]?.id);
    // Spent by its upgrade: it opens nothing a second time.
    const again = holdSocket(`${door}?ticket=${ticket}&renderer=${__MATTER_BUILD__}`);
    expect((await again.closed).code).toBe(1006);

    // A file of the Studio's, asked of the Mac's server under the Studio's
    // segment: its bytes, a span of them, its type, and its 404.
    const files = await tempFolder("computers-files");
    const wasm = join(files, "module.wasm");
    await writeFile(wasm, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
    const secret = await mac.run(Effect.service(StartSecret));
    const shell = { authorization: `Bearer ${Redacted.value(secret)}` };
    const under = (path: string) =>
      `/files/computers/${STUDIO.id}${new URL(fileUrl("app://files", path)).pathname}`;
    const whole = await got(mac.port, under(wasm), shell);
    expect([whole.status, whole.type, [...whole.body]]).toEqual([
      200,
      "application/wasm",
      [0, 97, 115, 109, 1, 0, 0, 0],
    ]);
    // Readable by the Mac's page, which loads it from app://matter.
    expect(whole.cors).toBe("app://matter");
    // A path that would name another host is a path on the Studio: the other
    // listener, and the session with it, is never asked.
    const elsewhere: string[] = [];
    const other = createServer((asked, answer) => {
      elsewhere.push(asked.url ?? "");
      answer.end("elsewhere");
    });
    await new Promise<void>((listening) => other.listen(0, "127.0.0.1", listening));
    onTestFinished(() => new Promise<void>((closed) => other.close(() => closed())));
    const { port: otherPort } = other.address() as { port: number };
    const away = await got(mac.port, `/computers/${STUDIO.id}//127.0.0.1:${otherPort}/x`, shell);
    expect([away.status, elsewhere]).toEqual([404, []]);
    const span = await got(mac.port, under(wasm), { ...shell, range: "bytes=1-3" });
    expect([span.status, span.body.toString()]).toEqual([206, "asm"]);
    expect((await got(mac.port, under(join(files, "none.txt")), shell)).status).toBe(404);
    // A package's file of the Studio's, by a span too: a video a quark ships seeks there.
    await studio.run(
      ServedPackages.use((served) =>
        served.remember([
          { manifest: { id: "weather" }, revision: "r1", directory: files } as InstalledQuark,
        ]),
      ),
    );
    const packaged = await got(
      mac.port,
      `/computers/${STUDIO.id}/quarks/weather/module.wasm?revision=r1`,
      {
        ...shell,
        range: "bytes=1-3",
      },
    );
    expect([packaged.status, packaged.body.toString()]).toEqual([206, "asm"]);
    // Without the segment, the Mac's own disk answers: one machine holds both here.
    expect(
      (await got(mac.port, under(wasm).replace(`/computers/${STUDIO.id}`, ""), shell)).status,
    ).toBe(200);
    // A device of the Mac's own can't reach the Studio through it.
    expect((await got(mac.port, under(wasm), {})).status).toBe(404);

    // The Studio ends the Mac in its Remote access: the open socket closes as
    // unpaired, and the next ticket is refused in words with no session.
    await studio.run(Devices.use((devices) => devices.unpair(device.devices[0]?.id ?? "")));
    expect((await client.closed).code).toBe(UNPAIRED_CLOSE);
    const refused = await mac.run(
      Effect.flip(Computers.use((computers) => computers.ticket(STUDIO.id))),
    );
    expect(refused).toMatchObject({ code: "COMPUTER_UNPAIRED" });
    expect(`${refused.message} ${refused.guidance} ${JSON.stringify(refused)}`).not.toContain(
      session,
    );
  },
);

test.skipIf(process.platform === "win32")(
  "Remove on the Mac ends its pairing on the Studio by one request, finds it ended already, says unknown when the Studio lets nobody in, and asks nothing while it is off",
  async () => {
    const studio = await started(await homeOf(STUDIO));
    const mac = await started(await homeOf(MAC), () => new URL(`http://127.0.0.1:${studio.port}`));
    const yes: Approves = () => Effect.succeed(true);
    await studio.run(Devices.use((devices) => devices.serve(true)));
    const pair = async () => {
      const link = await studio.run(Devices.use((devices) => devices.link("terminal", yes)));
      await mac.run(Computers.use((computers) => computers.add(link, CODE, null)));
    };
    const listed = async () => {
      const view = await studio.run(Devices.use((devices) => devices.view));
      return view.ok ? view.devices.map(({ name }) => name) : [];
    };
    await pair();
    expect(await listed()).toEqual(["Matter on mac"]);
    expect(await mac.run(Computers.use((computers) => computers.remove(STUDIO.id)))).toEqual({
      there: "unpaired",
    });
    expect(await listed()).toEqual([]);

    // Added again, then the Studio lets nobody in: Remove goes on, and says
    // its answer is unknown, not that the Studio surely lists the Mac.
    await pair();
    await studio.run(Devices.use((devices) => devices.serve(false)));
    expect(await mac.run(Computers.use((computers) => computers.remove(STUDIO.id)))).toEqual({
      there: "unconfirmed",
    });
    expect(await listed()).toEqual(["Matter on mac"]);
    await studio.run(Devices.use((devices) => devices.serve(true)));

    // Unpaired on the Studio first: its not-paired answer is Remove's done already.
    const view = await studio.run(Devices.use((devices) => devices.view));
    if (view.ok)
      for (const device of view.devices)
        await studio.run(Devices.use((devices) => devices.unpair(device.id)));
    await pair();
    const fresh = await studio.run(Devices.use((devices) => devices.view));
    await studio.run(
      Devices.use((devices) => devices.unpair(fresh.ok ? (fresh.devices[0]?.id ?? "") : "")),
    );
    expect(await mac.run(Computers.use((computers) => computers.remove(STUDIO.id)))).toEqual({
      there: "already",
    });

    // Off here, it is asked nothing, this neither.
    await pair();
    await mac.run(Computers.use((computers) => computers.turn(STUDIO.id, false)));
    expect(await mac.run(Computers.use((computers) => computers.remove(STUDIO.id)))).toEqual({
      there: "notAsked",
    });
    expect(await listed()).toEqual(["Matter on mac"]);
  },
);
