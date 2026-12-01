import { existsSync, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { onTestFinished } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { untilAborted } from "../src/quark-host/process-calls.ts";
import { openQuarkProcess } from "../src/quark-host/process-handle.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import type { RequestCaller } from "../src/sdk/confirmations.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { launch } from "./host-fixture.ts";
import { idleEvents, portsOf } from "./host-ports.ts";
import { tempFolder } from "./temp-folder.ts";

/** A backend whose open request outlives its caller's wait. */
async function running(opened: unknown[]) {
  const root = await tempFolder("open-call");
  const source = join(root, "package");
  const folder = resolve("tests/fixtures/open-call");
  await Effect.runPromise(linkKit(folder, resolve("node_modules")));
  await Effect.runPromise(buildQuarkPackage({ directory: folder, output: source }));
  const home = join(root, "home");
  await installQuark(home, source, { source: { kind: "folder", path: source } });
  const [quark] = await loadInstalledQuarks(home);
  if (!quark) throw new Error("No fixture installed");
  const records = processRecords(home);
  const scope = Effect.runSync(Scope.make());
  const process = Effect.runSync(
    openQuarkProcess(
      quark,
      launch,
      {
        ...idleEvents,
        open: (place, focus) => Effect.sync(() => void opened.push({ place, focus })),
      },
      () => undefined,
      records,
    ).pipe(
      Scope.provide(scope),
      Effect.provide(portsOf()),
      Effect.provideService(
        ProcessLedger,
        ledgerOf((pid) => records.track(pid)),
      ),
    ),
  );
  onTestFinished(() =>
    Effect.runPromise(
      Effect.ignore(process.stop("quarks")).pipe(Effect.andThen(Scope.close(scope, Exit.void))),
    ),
  );
  const handle = await Effect.runPromise(
    process.ready({
      home,
      grants: {},
      seen: false,
      connections: {},
      activationMs: 10_000,
    }),
  );
  return { handle, finished: join(quarkDataDir(home, "open-call"), "finished") };
}

it.live("a call that ends while who was behind it is read opens nothing", () =>
  Effect.promise(async () => {
    const opened: unknown[] = [];
    const { handle, finished } = await running(opened);
    let asked!: () => void;
    const askedFor = new Promise<void>((done) => {
      asked = done;
    });
    let answer!: (caller: RequestCaller) => void;
    const stop = new AbortController();
    const call = Effect.runPromise(
      untilAborted(
        handle.invoke(
          {
            service: "open-call.open",
            member: "show",
          },
          30_000,
          {
            asker: Effect.callback<RequestCaller>((resume) => {
              answer = (caller) => resume(Effect.succeed(caller));
              asked();
            }),
          },
        ),
        stop.signal,
      ),
    );
    void call.catch(() => {});
    await askedFor;
    stop.abort();
    await expect(call).rejects.toMatchObject({ code: "ABORTED" });
    answer({ kind: "person" });
    await new Promise<void>((done) => {
      const watcher = watch(dirname(finished), () => {
        if (existsSync(finished)) {
          watcher.close();
          done();
        }
      });
      onTestFinished(() => watcher.close());
      if (existsSync(finished)) {
        watcher.close();
        done();
      }
    });
    expect(await readFile(finished, "utf8")).toBe("failed");
    expect(opened).toEqual([]);
  }),
);

it.live("a person's open takes focus, while an agent's open leaves focus where it was", () =>
  Effect.promise(async () => {
    const opened: unknown[] = [];
    const { handle } = await running(opened);
    for (const caller of [{ kind: "person" }, { kind: "matter-agent" }] as const) {
      await Effect.runPromise(
        handle.invoke({ service: "open-call.open", member: "show" }, 30_000, {
          asker: Effect.succeed(caller),
        }),
      );
    }
    expect(opened).toEqual([
      { place: { view: "main", params: {} }, focus: true },
      { place: { view: "main", params: {} }, focus: false },
    ]);
  }),
);
