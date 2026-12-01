import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { HELD } from "../src/quark-host/failures.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { failureOf, problemOf } from "../src/sdk/errors.ts";
import { Agent } from "../src/server/agent.ts";
import { releaseQuarkAgents } from "../src/server/quark-agents.ts";
import { endpointAccessOf } from "./endpoint-access-of.ts";
import { fixture } from "./fixture.ts";
import { launch, testSupervisor } from "./host-fixture.ts";
import { callNowOn } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A supervisor running the fixture quark, and that quark's process as it
 * runs now. `closeAgents` stands for main's agents as that quark's stop
 * closes them, wired to the endpoint as main wires it. */
async function running(
  options: Parameters<typeof fixture>[1] = {},
  closeAgents?: (installation: string) => Promise<void>,
) {
  const { home, installed } = await fixture(await tempFolder("supervisor-stop"), options);
  /** Whether the quark's cleanup can't be verified from now on: what it ran
   * for main may still run. */
  const unverified = { now: false };
  const supervisor = testSupervisor(installed, {
    launch,
    home,
    processes: processRecords(home),
    ...(closeAgents
      ? {
          releaseAgents: ({ installation }) =>
            Effect.runPromise(
              releaseQuarkAgents(installation).pipe(
                Effect.provideService(
                  EndpointAccess,
                  endpointAccessOf({ revoke: (each) => supervisor.revokeAgentTokens(each) }),
                ),
                Effect.provideService(Agent, {
                  closeQuarkAgents: (each: string) =>
                    Effect.tryPromise({ try: () => closeAgents(each), catch: (error) => error }),
                } as unknown as Agent["Service"]),
              ),
            ),
        }
      : {
          releaseAgents: async () => {
            if (unverified.now)
              throw matterFailureOf({
                code: "PROCESS_STOP_FAILED",
                message: "Exit could not be verified",
              });
          },
        }),
  });
  cleanups.push(() => supervisor.close());
  supervisor.start();
  await expect.poll(() => supervisor.state.hostStatus).toBe("ready");
  let calls = 0;
  const pid = async () =>
    (
      (await callNowOn(supervisor, "fixture", `call-${calls++}`, {
        service: "fixture.workspace",
        member: "getState",
        input: {},
      })) as { pid: number }
    ).pid;
  const recorded = async () =>
    (JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as { pid: number }[]).map(
      (entry) => entry.pid,
    );
  return { home, supervisor, installed, unverified, pid, recorded };
}

test("a host whose stop couldn't be verified stays held, and no host starts in its place", async () => {
  const { home, supervisor, installed, unverified, pid, recorded } = await running();
  await pid();
  unverified.now = true;
  const refused = await supervisor.restart().catch((error: unknown) => error);
  const account = "agents: PROCESS_STOP_FAILED: Exit could not be verified";
  expect(refused).toMatchObject({
    code: "PROCESS_STOP_FAILED",
    description: `${installed[0]?.installation}: ${account}`,
  });
  expect(await readFile(join(home, "logs", "_matter.log"), "utf8")).toContain(account);
  // The refusal's new diagnosis stays in main: both boundary shapes keep their old words.
  const sent = { code: "PROCESS_STOP_FAILED", ...HELD };
  expect(failureOf(refused)).toEqual(sent);
  expect(problemOf(refused)).toEqual(sent);
  // Its installation stays held, so its stores aren't collected, and it says so.
  expect(supervisor.heldInstallations).toEqual([installed[0]?.installation]);
  expect(supervisor.state).toMatchObject({ hostStatus: "failed" });
  // Nothing started in its place: its own group went, verified, and with it its record.
  expect(await recorded()).toEqual([]);
  await expect(pid()).rejects.toBeDefined();
  // Asking again changes nothing: only a new Matter starts it again.
  await expect(supervisor.apply(installed)).rejects.toMatchObject({
    code: "PROCESS_STOP_FAILED",
    description: `${installed[0]?.installation}: ${account}`,
  });
  expect(await recorded()).toEqual([]);
});

test("a host whose quark's cleanup failed, its exit verified, is replaced", async () => {
  const { supervisor, pid } = await running({ cleanupFails: true });
  const before = await pid();
  await supervisor.restart();
  await expect.poll(() => supervisor.state.hostStatus).toBe("ready");
  expect(await pid()).not.toBe(before);
});

test("a stop that couldn't verify what a quark's agents ran still revokes their tokens", async () => {
  const { supervisor, installed } = await running({}, async () => {
    throw matterFailureOf({
      code: "PROCESS_STOP_FAILED",
      message: "A program its agent ran didn't stop",
    });
  });
  const installation = installed[0]?.installation ?? "";
  const endpoint = await supervisor.mcpEndpoint();
  const token = endpoint.issueAgentToken({ installation, key: "builder" });
  const status = async () =>
    (
      await fetch(endpoint.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
    ).status;
  expect(await status()).not.toBe(403);
  await supervisor.stop();
  // The quark is held, as its agent's program may still run; that program has no way in.
  expect(supervisor.heldInstallations).toEqual([installation]);
  expect(await status()).toBe(403);
});

test("a quark that stops as Matter quits releases its agents without opening the endpoint again", async () => {
  const { supervisor } = await running({}, async () => {});
  await supervisor.mcpEndpoint();
  await supervisor.close();
  expect(supervisor.state.hostStatus).toBe("stopped");
});
