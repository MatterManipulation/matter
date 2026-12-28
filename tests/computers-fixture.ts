import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Result from "effect/Result";
import { onTestFinished } from "vitest";
import type { HelpersDeps } from "../src/agent/helpers.ts";
import type { ComputerToolCall } from "../src/agent/protocol.ts";
import type { ComputerHelpersAnswer, ComputerToolAnswer } from "../src/contract/computer-agents.ts";
import { Devices } from "../src/door/devices.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { type AgentAskFailure, Computers } from "../src/server/computers.ts";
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

/** This computer, `self`, that added the computer `there`, which answers at
 * `port`: what the agent process (`ask`) and main's own tools (`toolThere`) ask
 * of it, through the real client. */
export const askingFrom = (self: object, there: object, port: number) =>
  Effect.promise(async () => {
    const home = await homeThatAdded("asking-computer", self, [there]);
    const runtime = ManagedRuntime.make(computersOver(home, port));
    onTestFinished(() => runtime.dispose());
    // What the agent process asks main, main asks there.
    const ask: HelpersDeps["elsewhere"]["ask"] = (computer, asked) =>
      Effect.promise(() =>
        runtime.runPromise(
          Effect.result(
            Computers.use(
              (
                computers,
              ): Effect.Effect<ComputerToolAnswer | ComputerHelpersAnswer, AgentAskFailure> =>
                asked.kind === "tool"
                  ? computers.tool(computer, asked.call, Duration.millis(asked.withinMs))
                  : computers.follow(computer, asked.truth),
            ),
          ),
        ),
      ).pipe(
        Effect.flatMap((result) =>
          Result.isSuccess(result) ? Effect.succeed(result.success) : Effect.fail(result.failure),
        ),
      );
    const knownAs = (id: string) =>
      Effect.promise(() => runtime.runPromise(Computers.use((computers) => computers.knownAs(id))));
    /** As a tool of main's asks. */
    const toolThere = (computer: string, call: ComputerToolCall) =>
      Effect.promise(() =>
        runtime.runPromise(
          Effect.result(
            Computers.use((computers) => computers.tool(computer, call, Duration.seconds(65))),
          ),
        ),
      ).pipe(
        Effect.flatMap((result) =>
          Result.isSuccess(result) ? Effect.succeed(result.success) : Effect.fail(result.failure),
        ),
      );
    return { ask, knownAs, toolThere };
  });
