import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { linkKit } from "../src/sdk/build/links.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { shellServing } from "../src/sdk/shell-hook.ts";
import type { WindowRequest } from "../src/sdk/windows.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { testHost } from "./host-fixture.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

/** A quark as Matter's page and host list it, with only what the rule reads. */
const listed = (id: string, status: QuarkDescriptor["status"], services: string[]) =>
  ({
    status,
    manifest: { id, services: Object.fromEntries(services.map((route) => [route, {}])) },
  }) as unknown as QuarkDescriptor;

test("Run has one quark to go to only while exactly one running quark serves the hook", () => {
  const terminal = listed("terminal", "ready", ["terminal.terminals", "terminal.shell"]);
  const console = listed("console", "ready", ["console.shell"]);
  const notes = listed("notes", "ready", ["notes.notes"]);
  expect(shellServing([])).toEqual({ kind: "none" });
  expect(shellServing([notes])).toEqual({ kind: "none" });
  expect(shellServing([notes, terminal])).toEqual({ kind: "one", quark: terminal });
  expect(shellServing([terminal, console])).toEqual({
    kind: "several",
    quarks: [terminal, console],
  });
  // One that serves it but doesn't run counts for nothing, whatever keeps it from running.
  for (const status of ["starting", "stopping", "unavailable", "failed", "disabled"] as const) {
    expect(shellServing([listed("terminal", status, ["terminal.shell"])])).toEqual({
      kind: "none",
    });
    expect(shellServing([terminal, listed("console", status, ["console.shell"])])).toEqual({
      kind: "one",
      quark: terminal,
    });
  }
  // Another quark's hook in its services is not its own.
  expect(shellServing([listed("notes", "ready", ["terminal.shell"])])).toEqual({ kind: "none" });
});

const PROBE = resolve("tests/fixtures/shell-probe");
/** The probe and a second quark serving the hook under another name, built once for the file. */
let built: { probe: string; second: string } | undefined;
const made: string[] = [];
beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), "matter-shell-"));
  // Under the checkout, so the copies resolve @matter/* without mutating the fixture.
  const probe = resolve("artifacts", `shell-probe-${randomUUID()}`);
  const copy = resolve("artifacts", `shell-second-${randomUUID()}`);
  made.push(root, probe, copy);
  await cp(PROBE, probe, { recursive: true, filter: sourceOnly });
  await cp(PROBE, copy, { recursive: true, filter: sourceOnly });
  const manifest = JSON.parse(await readFile(join(copy, "quark.json"), "utf8"));
  await writeFile(
    join(copy, "quark.json"),
    JSON.stringify({ ...manifest, id: "second-shell", title: "Second shell" }),
  );
  for (const folder of [probe, copy])
    await Effect.runPromise(linkKit(folder, resolve("node_modules")));
  await Effect.runPromise(buildQuarkPackage({ directory: probe, output: join(root, "probe") }));
  await Effect.runPromise(buildQuarkPackage({ directory: copy, output: join(root, "second") }));
  built = { probe: join(root, "probe"), second: join(root, "second") };
});
afterAll(() =>
  Promise.all(
    made.map((folder) =>
      Effect.runPromise(
        removeTree(folder).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
      ),
    ),
  ),
);

const hosts: QuarkHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
});

/** A host running `packages`, and every window request its quarks made. */
async function running(...packages: ("probe" | "second")[]) {
  if (!built) throw new Error("The fixtures weren't built");
  const home = join(await tempFolder("shell"), "home");
  for (const each of packages)
    await installQuark(home, built[each], { source: { kind: "folder", path: built[each] } });
  const windows: WindowRequest[] = [];
  const host = testHost(await loadInstalledQuarks(home), home, {
    windows: async (request) => {
      windows.push(request);
      return { ok: true, value: null };
    },
  });
  hosts.push(host);
  await host.start();
  for (const quark of host.state.quarks) expect(quark.status, quark.error).toBe("ready");
  return { host, windows };
}

const CODE = "cd \"my app\" &&\n  echo 'héllo' > out.txt\n";
const FOLDER = "/chosen/folder with spaces";

test("the one serving quark gets the code and an absolute folder unchanged, as the person's call, and its refusal is the failure", async () => {
  const { host, windows } = await running("probe");
  await expect(host.runShell(CODE, FOLDER)).resolves.toBeUndefined();
  // The probe opened its window on what it was given: the person's open takes their focus.
  expect(windows).toEqual([
    {
      action: "open",
      quark: "shell-probe",
      view: "ran",
      params: { code: CODE, folder: FOLDER },
      focus: true,
    },
  ]);
  await expect(host.runShell("refuse", FOLDER)).rejects.toMatchObject({
    code: "SHELL_REFUSED",
    message: "The probe won't run that.",
  });
  // A folder that isn't an absolute path never reaches the quark.
  await expect(host.runShell(CODE, "chosen/folder")).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(windows).toHaveLength(1);
});

test("with no running quark serving the hook, nothing runs and the failure is coded", async () => {
  const { host } = await running();
  await expect(host.runShell(CODE, FOLDER)).rejects.toMatchObject({ code: "SHELL_UNAVAILABLE" });
});

test("with two running quarks serving the hook, neither runs it and the failure names both", async () => {
  const { host, windows } = await running("probe", "second");
  const refused = await host.runShell(CODE, FOLDER).catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: "SHELL_AMBIGUOUS" });
  expect((refused as Error).message).toContain("Shell probe");
  expect((refused as Error).message).toContain("Second shell");
  expect(windows).toEqual([]);
});
