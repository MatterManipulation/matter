import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { onTestFinished } from "vitest";
import { Devices } from "../src/door/devices.ts";
import type { StartSecret } from "../src/door/start-secret.ts";
import type { ThisComputer } from "../src/home/computer.ts";
import { startHome } from "../src/home/home-format.ts";
import type { Computers } from "../src/server/computers.ts";
import type { Confirmations } from "../src/server/confirmations.ts";
import type { ServedPackages } from "../src/server/served-packages.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { owners } from "./main-owners.ts";
import { tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

export const STUDIO = { id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e", name: "studio" };
export const MAC = { id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" };

/** A home of a computer `self`, whose `tailscale` says the fixture's name. */
export async function homeOf(self: { id: string; name: string }) {
  const home = await tempFolder(`computer-${self.name}`);
  startHome(home);
  await tailscaleIn(home);
  await writeFile(join(home, "computer.json"), JSON.stringify(self));
  return home;
}

/** The whole server on `home` with its Remote access on, until it is stopped or
 * the test ends, reaching another computer's origin at `reach`'s. */
export async function started(home: string, reach?: (origin: string) => URL) {
  const { server } = await owners(home, reach ? { reach } : {});
  const runtime = ManagedRuntime.make(server);
  onTestFinished(() => runtime.dispose());
  // A device comes in only while this computer's Remote access is on.
  await runtime.runPromise(Devices.use((devices) => devices.serve(true)));
  const run = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      Devices | Computers | ThisComputer | Confirmations | StartSecret | ServedPackages
    >,
  ) => runtime.runPromise(effect);
  const { port } = await runtime.runPromise(Effect.service(WindowDoor));
  return { run, port, stop: () => runtime.dispose() };
}
