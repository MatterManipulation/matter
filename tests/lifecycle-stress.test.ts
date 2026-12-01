import { existsSync, watch } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { onTestFinished } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { fixture } from "./fixture.ts";
import { loadInstalledQuarks } from "./home.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const call = (host: QuarkHost, member: string) =>
  callNow(host, "fixture", { service: "fixture.workspace", member, input: {} });
const records = async (home: string) =>
  JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as { pid: number }[];
const failed = (host: QuarkHost) =>
  new Promise<void>((resolve) => {
    const stop = host.subscribe((state) => {
      if (state.quarks[0]?.status === "failed") {
        stop();
        resolve();
      }
    });
  });

// Seeds 2 and 5 found a crashed update still reported ready and a refused
// start left running. These traces fix the interleavings at those boundaries.
it.live(
  "an updated process that crashes stops being ready, and reapplying starts its same revision",
  () =>
    Effect.promise(async () => {
      const root = await tempFolder("lifecycle-update");
      const first = await fixture(root, { marker: "first" });
      const host = testHost(first.installed, first.home);
      onTestFinished(() => host.dispose());
      await host.start();
      const before = (await call(host, "getState")) as { pid: number };
      await fixture(root, { marker: "second" });
      const next = await loadInstalledQuarks(first.home);
      await host.apply(next);
      const updated = (await call(host, "getState")) as { pid: number; marker: string };
      expect(updated.marker).toBe("second");
      expect(updated.pid).not.toBe(before.pid);
      expect(alive(before.pid)).toBe(false);
      const ended = failed(host);
      await call(host, "crash");
      await ended;
      expect(host.state.quarks[0]?.error).toEqual(expect.any(String));
      await host.apply(next);
      expect(await call(host, "getState")).toMatchObject({ marker: "second" });
      await host.dispose();
      expect(await records(first.home)).toEqual([]);
      expect(alive(updated.pid)).toBe(false);
    }),
);

it.live("a refused start leaves no process behind", () =>
  Effect.promise(async () => {
    const root = await tempFolder("lifecycle-refusal");
    const { installed, home } = await fixture(root, { activation: "coded" });
    const host = testHost(installed, home);
    onTestFinished(() => host.dispose());
    await host.start();
    expect(host.state.quarks[0]?.status).toBe("failed");
    expect(host.state.quarks[0]?.error).toEqual(expect.any(String));
    await host.dispose();
    expect(await records(home)).toEqual([]);
  }),
);

it.live("quitting during an apply ends the gated start and empties its process ledger", () =>
  Effect.promise(async () => {
    const root = await tempFolder("lifecycle-quit");
    const { home } = await fixture(root, { activation: "gated", journal: true });
    const data = quarkDataDir(home, "fixture");
    await mkdir(data, { recursive: true });
    const started = new Promise<void>((resolve) => {
      const check = () => {
        if (existsSync(join(data, "journal.txt"))) resolve();
      };
      const watcher = watch(data, check);
      onTestFinished(() => watcher.close());
      check();
    });
    const host = testHost([], home, { processes: processRecords(home) });
    onTestFinished(() => host.dispose());
    await host.start();
    const applying = host.apply(await loadInstalledQuarks(home));
    await started;
    const [owned] = await records(home);
    expect(owned?.pid).toEqual(expect.any(Number));
    await host.dispose();
    await applying;
    expect(await records(home)).toEqual([]);
    expect(owned && alive(owned.pid)).toBe(false);
  }),
);
