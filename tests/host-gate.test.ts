import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import type { ProcessRecords } from "../src/home/processes.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { openQuarkProcess } from "../src/quark-host/process-handle.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { fixture } from "./fixture.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { launch, testHost, untilHost } from "./host-fixture.ts";
import { idleEvents, portsOf } from "./host-ports.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const object = { type: "object", additionalProperties: false };
/** `take`'s input: a number. */
const taking = { ...object, properties: { n: { type: "number" } }, required: ["n"] };

/** A running quark that counts every `take` and `unlisted` that reaches it,
 * under the manifest a test writes by hand. Built without the kit, its process
 * parses nothing, so whatever its count misses, the host refused. */
async function probe(services: Record<string, unknown>) {
  const root = await tempFolder("host-gate");
  await writeFile(
    join(root, "probe.ts"),
    `import { defineQuark, implement } from "@matter/sdk/backend";
import { defineService } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
let taken = 0;
const take = () => Effect.sync(() => {taken++;});
const probe = defineService("workspace", { take: {input: {n: Schema.Unknown}}, unlisted: {}, taken: {output: Schema.Finite} });
export default defineQuark({ services: [probe], start: Effect.succeed([
implement(probe, {take, unlisted: take, taken: () => Effect.succeed(taken)})
])});`,
  );
  const source = join(root, "package");
  await mkdir(join(source, "matter"), { recursive: true });
  await build({
    entryPoints: [join(root, "probe.ts")],
    outfile: join(source, QUARK_PACKAGE.backend.entry),
    bundle: true,
    platform: "node",
    format: "esm",
    nodePaths: [`${process.cwd()}/node_modules`],
    external: ["@matter/sdk", "@matter/sdk/*", "effect/*"],
  });
  await writeFile(join(source, "matter/icon.svg"), "<svg/>");
  await writeFile(
    join(source, "quark.json"),
    JSON.stringify({
      id: "probe",
      title: "Probe",
      description: "Counts what reaches it.",
      version: "1",
      kit: "2026.11.29.21",
      backend: QUARK_PACKAGE.backend,
      icon: "matter/icon.svg",
      operations: [],
      services: { "probe.workspace": services },
    }),
  );
  const home = join(root, "home");
  await installQuark(home, source, { source: { kind: "folder", path: source } });
  const host = testHost(await loadInstalledQuarks(home), home);
  onTestFinished(() => host.dispose());
  await host.start();
  const call = (member: string, input: JsonValue) =>
    callNow(host, "probe", { service: "probe.workspace", member, input });
  return { call, taken: () => call("taken", {}) };
}

test("the host refuses input its manifest's schema doesn't fit before the quark sees it", async () => {
  const { call, taken } = await probe({ take: { input: taking }, taken: { input: object } });
  await expect(call("take", { n: "one" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(call("take", { n: 1, extra: true })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  await expect(taken()).resolves.toBe(0);
  await call("take", { n: 1 });
  await expect(taken()).resolves.toBe(1);
});

test("a method the manifest doesn't declare is refused before the quark sees it, though its code serves one", async () => {
  const { call, taken } = await probe({ take: { input: taking }, taken: { input: object } });
  await expect(call("unlisted", {})).rejects.toMatchObject({ code: "UNKNOWN_METHOD" });
  await expect(taken()).resolves.toBe(0);
});

test("input that isn't JSON is refused, never sent as the JSON it would become", async () => {
  // Any object fits the method: only what JSON can't say is in the way.
  const { call, taken } = await probe({
    take: { input: { type: "object" } },
    taken: { input: object },
  });
  // As JSON, NaN is null.
  await expect(call("take", { n: Number.NaN })).rejects.toThrow();
  await expect(taken()).resolves.toBe(0);
  await call("take", { n: null });
  await expect(taken()).resolves.toBe(1);
});

test("a quark still starting is called by no one: the caller reads that it is starting, and the call never reaches it", async () => {
  const folder = await tempFolder("host-gate-starting");
  const { home, installed } = await fixture(folder, { activation: "gated" });
  const host = testHost(installed, home);
  onTestFinished(() => host.dispose());
  const add = { service: "fixture.workspace", member: "increment", input: { amount: 1 } };
  const before = host.state.quarks[0]?.run;
  const starting = host.start();
  // Its process is there, held in its start.
  await untilHost(host, (state) => state.quarks[0]?.run !== before);
  await expect(callNow(host, "fixture", add)).rejects.toMatchObject({ code: "QUARKS_STARTING" });
  await mkdir(quarkDataDir(home, "fixture"), { recursive: true });
  await writeFile(join(quarkDataDir(home, "fixture"), "release"), "");
  await starting;
  // The first call it takes counts from nothing: the refused one added none.
  await expect(callNow(host, "fixture", add)).resolves.toBe(1);
});

test("once Matter's quarks are stopping, a call isn't sent to one that still runs", async () => {
  const folder = await tempFolder("host-gate-stopping");
  const { home, installed } = await fixture(folder);
  const host = testHost(installed, home);
  onTestFinished(() => host.dispose());
  await host.start();
  const save = { service: "fixture.workspace", member: "saveSetting", input: { value: "late" } };
  const stopping = host.dispose();
  // Stopping has only begun: the quark's process is there, and would take the call.
  const refused = callNow(host, "fixture", save);
  await expect(refused).rejects.toMatchObject({ code: "QUARK_NOT_RUNNING" });
  // Refused, not interrupted: nothing of it may have run.
  await expect(refused).rejects.not.toMatchObject({ detail: { mayHaveRun: true } });
  await stopping;
  await expect(
    readFile(join(quarkDataDir(home, "fixture"), "setting.json"), "utf8"),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

function memoryLedger(): ProcessRecords {
  const owned = new Set<number>();
  const add: ProcessRecords["add"] = ({ pid }) => {
    owned.add(pid);
  };
  const remove = (pid: number) => {
    owned.delete(pid);
  };
  return {
    add,
    remove,
    track(pid) {
      add({ pid, ends: "group" });
      return () => remove(pid);
    },
    async reap() {
      return [];
    },
  };
}

test.each(["ended", "stopping"])(
  "a %s process refuses a late start, with the reason it ended",
  async (phase) => {
    const { installed, home } = await fixture(await tempFolder("late-start"));
    const quark = installed[0];
    if (!quark) throw new Error("Missing fixture");
    const records = memoryLedger();
    const scope = Effect.runSync(Scope.make());
    const process = Effect.runSync(
      openQuarkProcess(quark, launch, idleEvents, () => undefined, records).pipe(
        Scope.provide(scope),
        Effect.provide(portsOf()),
        Effect.provideService(
          ProcessLedger,
          ledgerOf((pid) => records.track(pid)),
        ),
      ),
    );
    onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
    const reason = "fixture ended while the start was held";
    const stopping = Effect.runPromise(
      phase === "stopping" ? Effect.asVoid(process.stop("quarks")) : process.kill(reason),
    );
    // Its start deadline is never armed: the start is refused before Start goes.
    await expect(
      Effect.runPromise(
        process.ready({
          home,
          grants: {},
          seen: false,
          connections: {},
          activationMs: 1000,
        }),
      ),
    ).rejects.toMatchObject({
      code: "QUARK_NOT_RUNNING",
      // The person reads that it is stopping; why it ended is the agent's.
      ...(phase === "ended" ? { reason, agentGuidance: expect.stringContaining(reason) } : {}),
    });
    await stopping;
  },
);
