import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { expect, onTestFinished, test } from "vitest";
import type { Standing } from "../src/contract/computers.ts";
import { APP_SERVED } from "../src/contract/start.ts";
import { type Approves, Devices } from "../src/door/devices.ts";
import { PLATFORM, ThisComputer } from "../src/home/computer.ts";
import { startHome } from "../src/home/home-format.ts";
import type { ReachingDevice } from "../src/renderer/bridges.ts";
import { PROBE_LIMIT_MS } from "../src/renderer/come-back.ts";
import type { Connection } from "../src/renderer/connections.ts";
import { type ReachLife, reach } from "../src/renderer/reach.ts";
import { detectedIcon } from "../src/sdk/computer-icons.ts";
import { Computers } from "../src/server/computers.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const STUDIO = { id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e", name: "studio" };
const MAC = { id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" };

async function homeOf(self: { id: string; name: string }) {
  const home = await tempFolder(`reach-${self.name}`);
  startHome(home);
  await tailscaleIn(home);
  await writeFile(join(home, "computer.json"), JSON.stringify(self));
  return home;
}

/** The whole server on `home`, until it is stopped or the test ends. */
async function started(home: string, reach?: (origin: string) => URL) {
  const { server } = await owners(home, reach ? { reach } : {});
  const runtime = ManagedRuntime.make(server);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await runtime.dispose();
  };
  onTestFinished(stop);
  const run = <A, E>(effect: Effect.Effect<A, E, Devices | Computers | ThisComputer>) =>
    runtime.runPromise(effect);
  // A device comes in only while this computer's Remote access is on.
  await runtime.runPromise(Devices.use((devices) => devices.serve(true)));
  const { port } = await runtime.runPromise(Effect.service(WindowDoor));
  return { run, port, stop };
}

/** A page's life the test steps: nothing waits by itself, the page shows.
 * `retries` are the waits before a new try, shorter than any probe's. */
function steppedLife() {
  const waiting: { ms: number; then: () => void }[] = [];
  /** The page's showing or focus changing, as the probe hears it. */
  const presence: { heard?: (() => void) | undefined } = {};
  const life: ReachLife = {
    after: (ms, then) => {
      const entry = { ms, then };
      waiting.push(entry);
      return () => {
        const at = waiting.indexOf(entry);
        if (at >= 0) waiting.splice(at, 1);
      };
    },
    shows: () => true,
    focused: () => false,
    onPresence: (heard) => {
      presence.heard = heard;
      return () => {
        presence.heard = undefined;
      };
    },
    onNetwork: () => () => {},
    random: () => 0,
  };
  const retries = () => waiting.filter(({ ms }) => ms < PROBE_LIMIT_MS);
  /** The next try, now: its wait is over. */
  const retry = () => {
    const [next] = retries();
    if (!next) throw new Error("No try waits");
    waiting.splice(waiting.indexOf(next), 1);
    next.then();
  };
  /** A probe's wait for its answer, run out now. */
  const lateNow = () => {
    const late = waiting.findLast(({ ms }) => ms === PROBE_LIMIT_MS);
    if (!late) throw new Error("No probe waits");
    waiting.splice(waiting.indexOf(late), 1);
    late.then();
  };
  const probes = () => waiting.filter(({ ms }) => ms === PROBE_LIMIT_MS).length;
  return { life, waiting, retries, retry, presence, lateNow, probes };
}

/** Where a computer stands and its connection, as the page hears them, with
 * a way to wait for the next of either. */
function heard() {
  const states: Standing["kind"][] = [];
  let connection: Connection | null = null;
  let next: (() => void) | undefined;
  const changed = () => {
    next?.();
    next = undefined;
  };
  return {
    states,
    connection: () => connection,
    told: {
      state: (state: Standing) => {
        states.push(state.kind);
        changed();
      },
      connection: (now: Connection | null) => {
        connection = now;
        changed();
      },
      trying: () => {},
    },
    /** Waits for `holds`, which each change reads again. */
    until: async (holds: () => boolean) => {
      while (!holds()) await new Promise<void>((resolve) => (next = resolve));
    },
  };
}

test.skipIf(process.platform === "win32")(
  "the Mac's page reaches the Studio by a ticket it buys, as that device, reads the Studio's own state over it, takes its new name as it is renamed, buys a new one once the Studio is back, and stops once the Studio ends it",
  async () => {
    const studioHome = await homeOf(STUDIO);
    const macHome = await homeOf(MAC);
    let studio = await started(studioHome);
    const mac = await started(macHome, () => new URL(`http://127.0.0.1:${studio.port}`));
    const yes: Approves = () => Effect.succeed(true);
    const link = await studio.run(Devices.use((devices) => devices.link("terminal", yes)));
    const added = await mac.run(Computers.use((computers) => computers.add(link, CODE, null)));

    // The Mac's own window, as far as reaching asks it: its server's tickets,
    // and the renames its connections hear, which its server keeps.
    const tickets: string[] = [];
    const naming: Promise<void>[] = [];
    const own = {
      computers: {
        kind: "link",
        ticket: (id: string) => {
          tickets.push(id);
          return mac.run(Computers.use((computers) => computers.ticket(id)));
        },
        named: (id: string) => {
          const kept = mac.run(Computers.use((computers) => computers.named(id)));
          naming.push(kept);
          return kept;
        },
        lost: (id: string, why: "unanswered" | "closed", underWay: number) =>
          mac.run(Computers.use((computers) => computers.lost(id, why, underWay))),
      },
      served: APP_SERVED,
      windowState: { fullScreen: false },
      platform: "linux",
      pathOf: () => null,
      inApp: true,
      openExternal: async () => {},
      keepDrafts: async () => {},
    } as unknown as ReachingDevice;
    const { life, retries, retry, presence, lateNow, probes } = steppedLife();
    const page = heard();
    const { stop } = reach(added, own, __MATTER_BUILD__, page.told, life);
    onTestFinished(stop);

    await page.until(() => page.connection() !== null);
    const connection = page.connection();
    expect(connection?.computer).toEqual({
      ...STUDIO,
      icon: detectedIcon(PLATFORM),
      platform: `${process.platform}-${process.arch}`,
    });
    expect(connection?.base).toBe(`/computers/${STUDIO.id}`);
    expect(connection?.matter.served).toEqual({
      files: `app://files/computers/${STUDIO.id}`,
      apps: `app://mcp-apps/computers/${STUDIO.id}`,
    });
    // A request goes to the Studio's Matter, and its answer is the Studio's.
    const state = await connection?.matter.state();
    expect(state?.hostStatus).toBeDefined();
    expect(connection?.matter.computer).toEqual({
      ...STUDIO,
      icon: detectedIcon(PLATFORM),
      platform: `${process.platform}-${process.arch}`,
    });
    // What only the Studio's desktop does says it is done there.
    await expect(connection?.matter.pickFile()).rejects.toMatchObject({
      message: "This is done in Matter on studio.",
    });

    // The Studio's person renames it: the connection here names it so at once,
    // over the socket it holds, on the same bridges.
    await studio.run(ThisComputer.use((self) => self.change({ name: "Big Tower" })));
    await page.until(() => page.connection()?.computer.name === "Big Tower");
    expect(page.connection()?.matter).toBe(connection?.matter);
    // And the Mac keeps it at once, before the Studio is ever away: its row, its
    // log and its failures say the name the Studio's person gave it.
    await Promise.all(naming);
    expect(
      (await mac.run(Computers.use((computers) => computers.listed))).map(({ name }) => name),
    ).toEqual(["Big Tower"]);

    // The page's focus changing says its presence there at once, as a page
    // on another device does.
    const asked = probes();
    presence.heard?.();
    expect(probes()).toBe(asked + 1);
    // A probe whose answer doesn't come in time gives the socket up at once,
    // before any close: the row and the windows say so now. The connection
    // stays, away, on the same bridges, which refuse what is asked at once:
    // nothing waits for a close a dead network may never bring.
    const late = page.connection();
    const underWay = late?.matter.state();
    lateNow();
    // What was under way has no known outcome, said with the name it goes by now.
    await expect(underWay).rejects.toMatchObject({
      code: "COMPUTER_DIDNT_ANSWER",
      message: "Big Tower didn't answer.",
    });
    expect(page.connection()?.state).toEqual({ kind: "away" });
    expect(page.connection()?.matter).toBe(late?.matter);
    // Just lost, it reads as reconnecting (`RECONNECTING_FOR_MS`).
    expect(page.states.at(-1)).toBe("reconnecting");
    await expect(late?.matter.state()).rejects.toMatchObject({
      code: "COMPUTER_AWAY",
      message: "Big Tower isn't reachable.",
      guidance: "Try again once Big Tower is back.",
    });
    retry();
    await page.until(() => page.connection()?.state.kind === "live");

    // The Studio quits: its connection is away, it reads as reconnecting, and
    // the next try waits for its step.
    await studio.stop();
    await page.until(
      () => page.connection()?.state.kind === "away" && page.states.at(-1) === "reconnecting",
    );
    expect(retries()).toHaveLength(1);
    await expect(
      mac.run(Computers.use((computers) => computers.ticket(STUDIO.id))),
    ).rejects.toMatchObject({
      message: "Matter couldn't reach Big Tower.",
    });

    // The Studio back on its home: the next try buys a new ticket and connects.
    studio = await started(studioHome);
    retry();
    await page.until(() => page.connection()?.state.kind === "live");
    expect(tickets).toEqual([STUDIO.id, STUDIO.id, STUDIO.id]);
    expect(page.connection()?.matter).not.toBe(connection?.matter);

    // The Studio ends the Mac in its Remote access: unpaired, and no more tries.
    const devices = await studio.run(Devices.use((each) => each.view));
    if (!devices.ok) throw new Error("The Studio can't read its devices");
    await studio.run(Devices.use((each) => each.unpair(devices.devices[0]?.id ?? "")));
    // Nothing of a computer that revoked this one stays, away or not.
    await page.until(() => page.states.at(-1) === "unpaired");
    expect(page.connection()).toBeNull();
    expect(retries()).toHaveLength(0);
  },
);

test.skipIf(process.platform === "win32")(
  "a reach stopped while connected ends everything of it: no probe, no wait, no presence heard, and its bridge asks nothing more",
  async () => {
    const studioHome = await homeOf(STUDIO);
    const macHome = await homeOf(MAC);
    const studio = await started(studioHome);
    const mac = await started(macHome, () => new URL(`http://127.0.0.1:${studio.port}`));
    const yes: Approves = () => Effect.succeed(true);
    const link = await studio.run(Devices.use((devices) => devices.link("terminal", yes)));
    const added = await mac.run(Computers.use((computers) => computers.add(link, CODE, null)));
    const own = {
      computers: {
        ticket: (id: string) => mac.run(Computers.use((computers) => computers.ticket(id))),
      },
      served: APP_SERVED,
      windowState: { fullScreen: false },
      platform: "linux",
      pathOf: () => null,
      inApp: true,
      openExternal: async () => {},
      keepDrafts: async () => {},
    } as unknown as ReachingDevice;
    const { life, waiting, presence } = steppedLife();
    const page = heard();
    const { stop } = reach(added, own, __MATTER_BUILD__, page.told, life);
    onTestFinished(stop);
    await page.until(() => page.connection() !== null);
    const connection = page.connection();
    // Connected, its probe paces and listens for the page's presence.
    expect(waiting.length).toBeGreaterThan(0);
    expect(presence.heard).toBeDefined();

    // Turned off or removed here: its reach stops.
    stop();
    expect(waiting).toEqual([]);
    expect(presence.heard).toBeUndefined();
    await expect(connection?.matter.state()).rejects.toMatchObject({ code: "COMPUTER_AWAY" });
  },
);
