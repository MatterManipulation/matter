// What `pnpm package`'s check asks of a packaged Matter's endpoint and reads
// of each answer (`scripts/package-check-reads.ts`), asked of the suite's test
// endpoint, so a tool's answer that would fail the check fails here first.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import {
  endpointCaller,
  installFolder,
  installRefusedWithoutKit,
  kitReady,
  shippedQuarks,
} from "../scripts/package-check-reads.ts";
import type { KitNow } from "../src/quark-host/ports.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { type TestMain, testEndpoint } from "./endpoint-on.ts";
import { testHost } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** A quark as Matter's state lists it, from `source`. */
const quark = (
  id: string,
  status: QuarkDescriptor["status"],
  source: QuarkDescriptor["source"],
): QuarkDescriptor => ({
  manifest: {
    id,
    title: id,
    version: "1.0.0",
    kit: "2026.11.30.05",
    backend: { entry: "matter/backend.mjs" },
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    icon: "icon.svg",
    description: `${id}.`,
    operations: [],
  },
  installation: id,
  revision: "r1",
  enabled: true,
  status,
  run: 1,
  source,
  rendererUrl: `app://matter/quarks/${id}/ui.js`,
});

const MATTERS = { kind: "matter" } as const;

/** The check's caller of the suite's test endpoint, over `quarks`, its kit and
 * its installs as main answers them. */
async function endpointOf(
  quarks: QuarkDescriptor[],
  main: { kit?: () => KitNow; installs?: TestMain["installs"] } = {},
) {
  const root = await tempFolder("package-check-reads");
  const host = testHost([], root);
  await host.start();
  onTestFinished(() => host.dispose());
  const mcp = await testEndpoint(host, root, {
    matter: true,
    state: { hostStatus: "ready", permissions: { installations: {}, seeWindows: true }, quarks },
    main,
  });
  onTestFinished(() => mcp.close());
  const token = (await readFile(join(root, "mcp-token"), "utf8")).trim();
  return endpointCaller({ url: mcp.url, token });
}

test("the check reads the quarks Matter comes with as ready and Matter's own, through the endpoint as it calls it", async () => {
  const call = await endpointOf([
    quark("appearance", "ready", MATTERS),
    quark("notes", "ready", { kind: "folder", path: "/work/notes" }),
  ]);
  expect(await shippedQuarks(call, ["appearance"], false)).toBe("ready");
});

test("the check waits while a quark it comes with starts, and past its wait fails on it", async () => {
  const call = await endpointOf([quark("appearance", "starting", MATTERS)]);
  expect(await shippedQuarks(call, ["appearance"], true)).toBe("starting");
  await expect(shippedQuarks(call, ["appearance"], false)).rejects.toThrow("appearance didn't run");
});

test("the check fails a quark it comes with that isn't Matter's own", async () => {
  const call = await endpointOf([quark("appearance", "ready", { kind: "folder", path: "/a" })]);
  await expect(shippedQuarks(call, ["appearance"], false)).rejects.toThrow(
    "appearance isn't Matter's own",
  );
});

test("the check waits on Matter's kit while it's made, and fails on a failed kit or workshop", async () => {
  let now: KitNow = { kit: { status: "preparing" } };
  const call = await endpointOf([], { kit: () => now });
  expect(await kitReady(call)).toBe(false);
  now = { kit: { status: "ready" } };
  expect(await kitReady(call)).toBe(true);
  now = {
    kit: {
      status: "failed",
      problem: { code: "KIT_UNAVAILABLE", message: "Matter's tools aren't ready" },
    },
  };
  await expect(kitReady(call)).rejects.toThrow("Matter's kit failed");
  now = {
    kit: { status: "ready" },
    workshopProblem: { code: "WORKSHOP_LINKED", message: "Agents can't build quarks here" },
  };
  await expect(kitReady(call)).rejects.toThrow("The workshop failed");
});

test("the check reads a folder install's answer as Matter's tool gives it: running, or refused for want of the kit", async () => {
  let reply: unknown = {
    ok: true,
    quark: {
      id: "check",
      title: "Check",
      version: "1.0.0",
      source: { kind: "folder", path: "/work/check" },
      views: {},
      tools: ["items"],
      running: true,
    },
  };
  const call = await endpointOf([], { installs: async () => reply });
  expect(await installFolder(call, "/work/check")).toMatchObject({ id: "check", running: true });
  reply = {
    ok: true,
    quark: { ...(reply as { quark: object }).quark, running: false, guidance: "It's turned off" },
  };
  await expect(installFolder(call, "/work/check")).rejects.toThrow("the starter didn't run");
  reply = { ok: false, code: "KIT_UNAVAILABLE", message: "Matter's tools aren't ready" };
  await installRefusedWithoutKit(call, "/work/check");
});
