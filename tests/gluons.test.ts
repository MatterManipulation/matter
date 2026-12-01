import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { afterAll, afterEach, beforeAll, onTestFinished } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import type { GluonChange, GluonRef, GluonState } from "../src/sdk/gluons.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { frameReader } from "../src/state/frames.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import type { QuarkHost, Supervisor } from "./host-fixture.ts";
import { launch, testHost, testSupervisor } from "./host-fixture.ts";
import { callNow, callNowOn } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

/** Resolve on a published change, including one already received. */
const news = new EventEmitter();
function observed<A>(): A[] {
  const values: A[] = [];
  Object.defineProperty(values, "push", {
    value: (...items: A[]) => {
      const size = Array.prototype.push.apply(values, items);
      news.emit("change");
      return size;
    },
  });
  return values;
}
function published(check: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const changed = () => {
      try {
        check();
        news.off("change", changed);
        resolve();
      } catch {
        /* Wait for the next publication. */
      }
    };
    news.on("change", changed);
    onTestFinished(() => {
      news.off("change", changed);
      reject(new Error("Publication never arrived"));
    });
    changed();
  });
}
function ready(supervisor: Supervisor): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (supervisor.state.hostStatus === "ready") {
        stop();
        resolve();
      }
    };
    const stop = supervisor.subscribe(check);
    onTestFinished(() => {
      stop();
    });
    check();
  });
}
/** Observe the fixture's find entry through its real state stream. */
function finding(host: QuarkHost): Promise<void> {
  return new Promise((resolve, reject) => {
    const reader = frameReader();
    const stop = host.subscribeServices((event) => {
      if (!("frame" in event)) return;
      const value = reader(event.frame) as { finds?: string[] } | undefined;
      if (value?.finds?.includes("start slow")) {
        stop();
        host.unwatch("notes", watch);
        resolve();
      }
    });
    onTestFinished(() => {
      stop();
    });
    const watch = crypto.randomUUID();
    const opened = host.watch("notes", "notes.workspace", "state", watch);
    if (!opened.ok) {
      stop();
      reject(new Error(opened.error.message));
    }
  });
}

const hosts: QuarkHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
});

/** The fixture, Notes, which offers its notes, built once for the file. */
let built: { folder: string; output: string } | undefined;
const made: string[] = [];
beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), "matter-gluons-"));
  // Under the checkout, so the quark resolves @matter/* as a quark in quarks/ does.
  const folder = resolve("artifacts", `gluons-${randomUUID()}`);
  made.push(root, folder);
  await cp(resolve("tests/fixtures/gluons"), folder, { recursive: true });
  const output = join(root, "notes");
  await Effect.runPromise(buildQuarkPackage({ directory: folder, output }));
  built = { folder, output };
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

/** Notes, installed in a fresh home. */
async function install() {
  if (!built) throw new Error("Notes wasn't built");
  const home = join(await tempFolder("gluons"), "home");
  await installQuark(home, built.output, { source: { kind: "folder", path: built.folder } });
  return { home, quarks: await loadInstalledQuarks(home) };
}

async function running() {
  const { home, quarks } = await install();
  const host = testHost(quarks, home);
  hosts.push(host);
  await host.start();
  for (const quark of host.state.quarks) expect(quark.status, quark.error).toBe("ready");
  const call = (quark: string, member: string, input: unknown = {}) =>
    callNow(host, quark, {
      service: `${quark}.workspace`,
      member,
      input: input as import("../src/sdk/json.ts").JsonValue,
    });
  return { host, installed: quarks, call };
}

const described = (title: string): GluonState => ({
  type: "described",
  description: { title, status: "Saved" },
});

it.live(
  "a quark offers its items as gluons: Matter searches them, stamped with whose they are, and watches one through changes and its owner's restart",
  () =>
    Effect.promise(async () => {
      const { host, installed, call } = await running();
      const { id } = (await call("notes", "add", { title: "Groceries" })) as { id: string };
      await call("notes", "add", { title: "Taxes" });
      const limited = await host.gluons.search("notes", { limit: 1 });
      expect(limited.items.map((item) => item.title)).toEqual(["Groceries"]);
      expect(limited.more).toBe(true);

      const page = await host.gluons.search("notes", { query: "Groc", limit: 10 });
      expect(page).toEqual({
        items: [
          {
            quark: { id: "notes", installation: installed[0]?.installation, title: "Notes" },
            kind: "pinned-note",
            id,
            title: "Groceries",
          },
        ],
        more: false,
      });
      const [groceries] = page.items as [GluonRef];

      const heard = observed<GluonState | null>();
      const unwatch = host.gluons.watch(groceries, (state) => heard.push(state));
      await published(() => expect(heard).toEqual([described("Groceries")]));
      // A second watcher shares the one watch, and hears its state at once.
      const also = observed<GluonState | null>();
      host.gluons.watch(groceries, (state) => also.push(state))();
      expect(also).toEqual([described("Groceries")]);
      await call("notes", "rename", { id, title: "Groceries, Saturday" });
      await published(() => expect(heard.at(-1)).toEqual(described("Groceries, Saturday")));

      // Its owner stops: what it said is no longer current; once back, it is described again.
      await host.apply(installed.map((quark) => ({ ...quark, enabled: false })));
      await published(() => expect(heard.at(-1)).toBeNull());
      await host.apply(installed);
      // Notes started afresh, with no notes: Groceries is gone.
      await published(() => expect(heard.at(-1)).toEqual({ type: "gone" }));
      expect(heard).toEqual([
        described("Groceries"),
        described("Groceries, Saturday"),
        null,
        { type: "gone" },
      ]);
      unwatch();
    }),
);

it.live(
  "an owner that can't tell shows its failure until it can, and an item removed or a quark uninstalled is gone",
  () =>
    Effect.promise(async () => {
      const { host, call } = await running();
      const { id } = (await call("notes", "add", { title: "Groceries" })) as { id: string };
      const [groceries] = (await host.gluons.search("notes", { limit: 10 })).items as [GluonRef];
      const heard = observed<GluonState | null>();
      host.gluons.watch(groceries, (state) => heard.push(state));
      await published(() => expect(heard).toEqual([described("Groceries")]));
      await call("notes", "unreachable", { id });
      await published(() =>
        expect(heard.at(-1)).toEqual({
          type: "failed",
          problem: {
            code: "GLUON_OWNER_FAILED",
            message: expect.any(String),
            report: expect.any(String),
          },
        }),
      );
      await call("notes", "remove", { id });
      await published(() => expect(heard.at(-1)).toEqual({ type: "gone" }));

      // Another of its notes, watched as Notes is removed: gone without asking anyone.
      const { id: taxes } = (await call("notes", "add", { title: "Taxes" })) as { id: string };
      const left = observed<GluonState | null>();
      host.gluons.watch({ ...groceries, id: taxes }, (state) => left.push(state));
      await published(() => expect(left).toEqual([described("Taxes")]));
      await host.apply([]);
      await published(() => expect(left.at(-1)).toEqual({ type: "gone" }));
      // A reference to an installation that isn't installed is gone at once.
      const stale: (GluonState | null)[] = [];
      host.gluons.watch(
        { ...groceries, quark: { ...groceries.quark, installation: "removed" } },
        (state) => stale.push(state),
      );
      expect(stale).toEqual([{ type: "gone" }]);
    }),
);

it.live(
  "an owner that says a whole kind changed has each of its watched items described again",
  () =>
    Effect.promise(async () => {
      const { host, call } = await running();
      await call("notes", "add", { title: "Groceries" });
      await call("notes", "add", { title: "Taxes" });
      const items = (await host.gluons.search("notes", { limit: 10 })).items as GluonRef[];
      const heard = items.map((item) => {
        const states = observed<GluonState | null>();
        host.gluons.watch(item, (state) => states.push(state));
        return states;
      });
      const last = () => heard.map((states) => states.at(-1));
      await published(() => expect(last()).toEqual([described("Groceries"), described("Taxes")]));
      await call("notes", "renameAll", { suffix: ", done" });
      await published(() =>
        expect(last()).toEqual([described("Groceries, done"), described("Taxes, done")]),
      );
    }),
);

it.live(
  "a newer search of a quark cancels the one running, whose caller hears it was superseded",
  () =>
    Effect.promise(async () => {
      const { host, call } = await running();
      await call("notes", "add", { title: "fast notes" });
      const entered = finding(host);
      const slow = host.gluons.search("notes", { query: "slow", limit: 10 }).then(
        () => "completed",
        (error: { code: string }) => error.code,
      );
      await entered;
      const fast = host.gluons.search("notes", { query: "fast", limit: 10 });
      await call("notes", "release");
      const fastPage = await fast;
      expect(await slow).toBe("GLUON_SEARCH_SUPERSEDED");
      expect(fastPage.items.map((item) => item.title)).toEqual(["fast notes"]);
      // The older one's handler was interrupted: it never ended its work.
      expect(await call("notes", "finds")).toEqual(["start slow", "start fast", "end fast"]);
    }),
);

it.live(
  "Matter's page hears the gluons it shows through main, and no other connection does, across a restart of the quarks, and searches one quark",
  () =>
    Effect.promise(async () => {
      const { home, quarks } = await install();
      const supervisor = testSupervisor(quarks, { launch, home, processes: processRecords(home) });
      onTestFinished(() => supervisor.close());
      const heard = observed<GluonChange[]>();
      supervisor.subscribeGluons((changes) => heard.push(changes));
      // Another connection, which shows no gluon, hears none of the window's.
      const elsewhere = supervisor.connect();
      // Before any host runs, a search says why it has no answer.
      await expect(supervisor.searchGluons("notes", "early", { limit: 10 })).rejects.toMatchObject({
        code: "QUARKS_STARTING",
      });
      supervisor.start();
      await ready(supervisor);
      const { id } = (await callNowOn(supervisor, "notes", "add", {
        service: "notes.workspace",
        member: "add",
        input: { title: "Groceries" },
      })) as { id: string };
      const {
        items: [groceries],
      } = await supervisor.searchGluons("notes", "search-1", { limit: 10 });
      if (!groceries) throw new Error("Notes found nothing");
      const gluon = { quark: groceries.quark, kind: groceries.kind, id };
      supervisor.watchGluons([gluon]);
      await published(() =>
        expect(heard.flat()).toEqual([
          {
            gluon,
            state: { type: "described", description: { title: "Groceries", status: "Saved" } },
          },
        ]),
      );
      // While no host runs, nothing it said is current; the next one says again.
      await supervisor.restart();
      await published(() =>
        expect(heard.flat().at(-1)).toEqual({ gluon, state: { type: "gone" } }),
      );
      expect(heard.flat().map(({ state }) => state?.type ?? null)).toContain(null);
      expect(elsewhere.heard.filter(([path]) => path === "matter.gluons.onChange")).toEqual([]);
      // A search the window cancels by its request answers ABORTED.
      const slow = supervisor.searchGluons("notes", "search-2", { query: "slow", limit: 10 });
      const stopped = expect(slow).rejects.toMatchObject({ code: "ABORTED" });
      supervisor.cancel("search-2");
      await callNowOn(supervisor, "notes", "release", {
        service: "notes.workspace",
        member: "release",
      });
      await stopped;
    }),
);

it.live("an agent adds a note through its service tool and finds its gluon through Matter", () =>
  Effect.promise(async () => {
    const { home, quarks } = await install();
    const supervisor = testSupervisor(quarks, { launch, home, processes: processRecords(home) });
    onTestFinished(() => supervisor.close());
    supervisor.start();
    await ready(supervisor);
    const { url, agentToken } = await supervisor.mcpEndpoint();
    /** A tool, called as Matter's own agent calls it from Claude. */
    const call = async (name: string, input: Record<string, unknown>) => {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: input, _meta: { "claudecode/toolUseId": `toolu_${name}` } },
        }),
      });
      return (await response.json()).result;
    };
    const answer = (result: { content: { text: string }[] }) =>
      JSON.parse(result.content[0]?.text ?? "");
    const notes = { id: "notes", installation: quarks[0]?.installation, title: "Notes" };
    const added = await call("matter_notes_add", { title: "Groceries" });
    const { id } = answer(added);
    const found = await call(MATTER_TOOLS.gluons, { query: "Groc" });
    expect(answer(found)).toEqual({
      quarks: [
        { quark: notes, gluons: [{ kind: "pinned-note", id, title: "Groceries" }], more: false },
      ],
    });
    expect(found.content[0]?.text).not.toContain("\n");
    const unknown = await call(MATTER_TOOLS.gluons, { quark: "atlas" });
    expect(answer(unknown)).toMatchObject({ ok: false, code: "GLUONS_NONE" });
  }),
);
