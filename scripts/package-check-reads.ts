import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import * as Effect from "effect/Effect";
import { beginSession } from "../src/sdk/build/mcp-bridge.ts";

/**
 * What `pnpm package`'s check (`scripts/package-check.mjs`) asks of a packaged
 * Matter's endpoint and reads of each answer, in one place:
 * `tests/package-check-reads.test.ts` asks the same of the suite's test
 * endpoint, so a tool's answer that would fail the check fails `pnpm test`.
 * The install's and the installed quark's own reads need a real build, which
 * only the packaged check makes.
 */

/** A JSON answer of one of Matter's tools. */
type Answer = Record<string, unknown>;

/** One of Matter's tools, called as the check calls it. */
export type MatterCall = (name: string, args: Record<string, unknown>) => Promise<Answer>;

/** Calls Matter's tools through the endpoint at `url` with its `token`, as an
 * agent does, in a session of its own, as any outside client's calls are.
 * Each call may take `ms`. */
export function endpointCaller(
  endpoint: { readonly url: string; readonly token: string },
  ms = 300_000,
) {
  let session: Promise<string> | undefined;
  const call: MatterCall = async (name, args) => {
    session ??= Effect.runPromise(beginSession(endpoint));
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${endpoint.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-session-id": await session,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(ms),
    });
    const text = await response.text();
    const body = text.startsWith("event:")
      ? (text.split("\n").find((line) => line.startsWith("data:")) ?? "").slice(5)
      : text;
    const result = JSON.parse(body).result;
    assert.ok(result && !result.isError, `${name} failed: ${body}`);
    return JSON.parse(result.content[0].text);
  };
  return call;
}

/** Whether the quarks Matter comes with (`shipped`, their IDs) run, each
 * Matter's own: "starting" while one still starts and `mayWait`; otherwise
 * each must be ready, from Matter itself. */
export async function shippedQuarks(
  call: MatterCall,
  shipped: readonly string[],
  mayWait: boolean,
): Promise<"starting" | "ready"> {
  const { quarks } = (await call("matter_quarks", {})) as {
    quarks: { id: string; status: string }[];
  };
  if (mayWait && quarks.some((quark) => quark.status === "starting")) return "starting";
  for (const id of shipped) {
    const quark = quarks.find((entry) => entry.id === id);
    assert.equal(quark?.status, "ready", `${id} didn't run: ${JSON.stringify(quark)}`);
    // The compact list leaves the source to the quark's own detail.
    const { source } = await call("matter_quarks", { quark: id });
    assert.deepEqual(source, { kind: "matter" }, `${id} isn't Matter's own`);
  }
  return "ready";
}

/** Whether Matter's tools for building are ready, as an agent reads them: its
 * `kit` is said only while it isn't, and the workshop's problem only when
 * there is one. A failed kit or workshop fails the check. */
export async function kitReady(call: MatterCall): Promise<boolean> {
  const { kit, workshopProblem } = (await call("matter_quarks", {})) as {
    kit?: { status: string; problem?: unknown };
    workshopProblem?: unknown;
  };
  assert.notEqual(kit?.status, "failed", `Matter's kit failed: ${JSON.stringify(kit?.problem)}`);
  assert.equal(
    workshopProblem,
    undefined,
    `The workshop failed: ${JSON.stringify(workshopProblem)}`,
  );
  return kit === undefined;
}

/** Installs the quark in `folder` through Matter and waits on it as
 * `matter-quark install` does: a long build goes on as a task, which on a slow
 * machine, under Rosetta or emulation, takes that long. It must then run. */
export async function installFolder(call: MatterCall, folder: string): Promise<Answer> {
  let installed = await call("matter_quark_install_folder", { folder });
  while (
    typeof installed.task === "string" &&
    ["running", "waiting"].includes(String(installed.status))
  ) {
    await delay(1_000);
    installed = await call("matter_task", { task: installed.task });
  }
  assert.equal(installed.running, true, `the starter didn't run: ${JSON.stringify(installed)}`);
  return installed;
}

/** A folder install Matter refuses as its kit couldn't be prepared. */
export async function installRefusedWithoutKit(call: MatterCall, folder: string): Promise<void> {
  const refused = await call("matter_quark_install_folder", { folder });
  assert.equal(refused.code, "KIT_UNAVAILABLE", JSON.stringify(refused));
}

/** The installed starter's own tool (`items`, as `matter_check_items`) answers a list. */
export async function starterAnswers(call: MatterCall): Promise<void> {
  const items = await call("matter_check_items", {});
  assert.ok(Array.isArray(items), `its tool didn't answer: ${JSON.stringify(items)}`);
}
