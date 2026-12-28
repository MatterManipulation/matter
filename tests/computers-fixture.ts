import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Devices } from "../src/door/devices.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { Computers } from "../src/server/computers.ts";
import { Updates } from "../src/updates/updates.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** Computers and this computer over `home`, each other computer asked at
 * `reach`: a loopback port, or where the test says. A development run here
 * unless `updates` says: another build there is outdated, neither side older. */
export const computersOver = (
  home: string,
  reach: number | (() => URL),
  updates = Updates.layerOff("0.0.0-test", false),
) =>
  Computers.layerWith(
    typeof reach === "number" ? () => new URL(`http://127.0.0.1:${reach}`) : reach,
  ).pipe(
    Layer.provideMerge(updates),
    Layer.provideMerge(ThisComputer.layer),
    Layer.provideMerge(Devices.layerWith(fakeTailscale())),
    Layer.provideMerge(HomeFiles.layer),
    Layer.provide(Home.layerTest(home)),
  );

/** A home of this computer, `self`, that has added `computers`. */
export async function homeThatAdded(name: string, self: object, computers: readonly unknown[]) {
  const home = await tempFolder(name);
  await writeFile(join(home, "computer.json"), JSON.stringify(self));
  await writeFile(join(home, "computers.json"), JSON.stringify({ computers }));
  return home;
}

/** The computers `computers.json` holds now. */
export const keptComputers = (home: string) =>
  Effect.promise(
    async () =>
      (
        JSON.parse(await readFile(join(home, "computers.json"), "utf8")) as {
          computers: { id: string; name: string }[];
        }
      ).computers,
  );
