import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, test } from "vitest";
import { Permissions } from "../src/home/permissions.ts";
import { identityOf } from "../src/quark-host/identity.ts";
import { reachNew } from "../src/quark-host/matter-tools/installs.ts";
import { fillKit } from "../src/sdk/build/fill-kit.ts";
import type {
  ConfirmationInput,
  ConfirmationOutcome,
  RequestCaller,
} from "../src/sdk/confirmations.ts";
import type { QuarkChange } from "../src/sdk/desktop.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { agentInstalls } from "../src/server/agent-installs.ts";
import { agentMarketplaces } from "../src/server/agent-marketplaces.ts";
import { agentRemovals } from "../src/server/agent-removals.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { unmoved } from "../src/unmoved.ts";
import { askOf, confirmationsOf } from "./confirmations-of.ts";
import { type Answer, agentRequest, testTools } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import { loadInstalledQuarks, removeQuark, setQuarkEnabled } from "./home.ts";
import { buildEnvironment, testHost } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { loadedOn, snapshotOn } from "./quarks-snapshot.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Matter's install path without Electron: the installer, a running host with
 * one other quark, and Matter's tools answering as they do on the MCP endpoint. */
async function workbench(afterMs?: number, { keptBuilds }: { keptBuilds?: true } = {}) {
  const root = await tempFolder("agent-quarks");
  const { home } = await fixture(root, { id: "other" });
  const installer = installerOn({
    home,
    ...buildEnvironment,
    ...(keptBuilds ? { keptBuilds } : {}),
    installed: () => loadInstalledQuarks(home),
    // No marketplace of Matter's own here: an address nothing answers at.
    official: { url: join(root, "no-official.git") },
  });
  const { run } = installer;
  // As main has it: a quark replaced from another source starts with no
  // allowed actions, in the installer's own record of them.
  const switches = await run(Permissions);
  const runPermissions = run;
  const runPermissionsSync = Effect.runSyncWith(await run(Effect.context<Permissions>()));
  let running = await loadInstalledQuarks(home);
  const host = testHost(running, home);
  cleanups.push(() => host.dispose());
  await host.start();
  // A restart of the other quark would show as another status.
  const seen = new Set<string | undefined>();
  host.subscribe((state) =>
    seen.add(state.quarks.find((quark) => quark.manifest.id === "other")?.status),
  );
  const change = async (apply: () => Promise<unknown>): Promise<QuarkChange> => {
    try {
      await apply();
      const next = await loadedOn(home);
      // As if each quark's window were open: a watcher checks as it would on screen.
      host.setSeen(next.quarks.map((quark) => quark.manifest.id));
      if (await host.apply(next.quarks)) running = next.quarks;
      return { ok: true, quarks: await snapshotOn(home) };
    } catch (error) {
      return { ok: false, problem: problemOf(error) };
    }
  };
  /** What the person answers when asked to confirm, in order; a function
   * answers after doing what the person does meanwhile. */
  const answers: (ConfirmationOutcome | (() => Promise<ConfirmationOutcome>))[] = [];
  const asked: string[] = [];
  /** Who each card named as the agent that asked. */
  const callers: (RequestCaller | undefined)[] = [];
  const confirm = (input: ConfirmationInput, _signal: AbortSignal, caller?: RequestCaller) => {
    asked.push(input.title);
    callers.push(caller);
    const answer = answers.shift() ?? { decision: "timeout" };
    return {
      waiting: true,
      outcome: Promise.resolve(typeof answer === "function" ? answer() : answer),
    };
  };
  const install = askOf(
    agentInstalls({
      installer: await installer.service(),
      change: (built) => unmoved(() => change(() => run(built))),
      running: Effect.sync(() => running),
      state: Effect.sync(() => host.state),
    }),
    confirm,
  );
  const installed = async () => (await loadedOn(home)).quarks;
  const removal = agentRemovals({
    home,
    installed: unmoved(installed),
    remove: (target, source) => unmoved(() => change(() => removeQuark(home, target, source))),
  });
  const remove: Answer<Parameters<typeof removal>[0]> = (request, signal, turns, asker) =>
    Effect.runPromise(
      removal(request, { ...(turns ? { turns } : {}), ...(asker ? { asker } : {}) }).pipe(
        Effect.provideService(Confirmations, confirmationsOf(confirm)),
      ),
      { signal },
    );
  const marketplaces = await installer.marketplaces.service();
  const market = askOf(
    agentMarketplaces({
      marketplaces,
      installer: await installer.service(),
      installed: unmoved(installed),
    }),
    confirm,
  );
  const tools = testTools(home, {
    host,
    ...(afterMs === undefined ? {} : { afterMs }),
    main: { installs: install, removals: remove, marketplaces: market },
  });
  cleanups.push(() => tools.dispose());
  const { tasks } = tools;
  // An agent outside Matter calls, as the endpoint names it.
  const request = { ...agentRequest(), asker: Effect.succeed({ kind: "outside" as const }) };
  const result = (name: string, args: unknown) => tools.call(name, args, request);
  const text = async (name: string, args: unknown) =>
    ((await result(name, args)).content[0] as { text: string }).text;
  const call = async (name: string, args: unknown) => JSON.parse(await text(name, args));
  /** As one of Matter's own engines calls, which lists Matter's tools again once they move. */
  const callFollowing = async (name: string, args: unknown) =>
    JSON.parse(
      ((await tools.call(name, args, { ...request, follows: true })).content[0] as { text: string })
        .text,
    );
  /** A call that answers with a task, then the task's result once it ends. */
  const settle = async (name: string, args: unknown) => {
    const answer = await call(name, args);
    expect(answer).toMatchObject({ ok: true, task: expect.stringMatching(/^t-/) });
    await tasks.ended(answer.task);
    return call("matter_task", { task: answer.task });
  };
  const checks = async (id: string) => {
    const result = (await host.query(`matter_${id}_checks`, {})) as {
      content: { text: string }[];
    };
    return JSON.parse(result.content[0]?.text ?? "[]") as { ok: boolean; note: string }[];
  };
  return {
    root,
    home,
    host,
    change,
    install,
    result,
    text,
    call,
    settle,
    callFollowing,
    checks,
    seen,
    answers,
    asked,
    callers,
    switches: {
      get current() {
        return runPermissionsSync(switches.current);
      },
      set: (installation: string, id: string, allowed: boolean) =>
        runPermissions(switches.set(installation, id, allowed)),
    },
  };
}

/** The watch example, a quark with a timer that checks something, copied and
 * renamed the way the guide tells an agent to. */
async function watcher(home: string, id: string) {
  const folder = join(home, "workshop", id);
  await cp(resolve("templates/examples/watch"), folder, { recursive: true });
  await Effect.runPromise(fillKit(folder));
  for (const file of ["quark.json"]) {
    const path = join(folder, file);
    await writeFile(path, (await readFile(path, "utf8")).replaceAll("example-watch", id));
  }
  await writeFile(
    join(folder, "src/check.ts"),
    'export async function check(_signal: AbortSignal) { return { ok: true, note: "Nothing yet" }; }\n',
  );
  await rm(join(folder, "test"), { recursive: true });
  await writeFile(
    join(folder, "src/service.ts"),
    `import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const Check = Schema.Struct({ at: Schema.String, ok: Schema.Boolean, note: Schema.String });
export const Watch = defineService("workspace", {
  state: Schema.Struct({ checks: Schema.Array(Check) }),
  checks: { output: Schema.Array(Check), tool: { title: "Read checks", description: "Read the latest checks", read: true } },
});
`,
  );
  await writeFile(
    join(folder, "src/index.ts"),
    `import { defineQuark, implement, Quark, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { check } from "./check.js";
import { Watch } from "./service.js";
export default defineQuark({ services: [Watch], start: Effect.gen(function* () {
  const quark = yield* Quark;
  const state = yield* State.stored(Watch.state, { file: "watch.json", initial: { checks: [] } });
  const result = yield* Effect.promise((signal) => check(signal));
  yield* state.change((draft) => { draft.checks.unshift({ at: new Date().toISOString(), ...result }); });
  return [implement(Watch, { state, checks: () => Effect.map(state.get, ({ checks }) => checks) })];
}) });
`,
  );
  await writeFile(
    join(folder, "ui/index.tsx"),
    `import { defineUi } from "@matter/sdk/window";
import { views } from "./views.js";
export default defineUi({ views, components: { main: () => null } });
`,
  );
  await editCheck(folder, "Checked");
  await writeFile(
    join(folder, "ui/views.ts"),
    `import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
export const views = defineViews({ main: { title: "Watch", params: Schema.Struct({}) } });
`,
  );
  return folder;
}
const editCheck = (folder: string, note: string) =>
  writeFile(
    join(folder, "src/check.ts"),
    `export async function check(_signal: AbortSignal) { return { ok: true, note: ${JSON.stringify(note)} }; }\n`,
  );

describe("an agent builds a quark", () => {
  test("a folder that takes longer to build than a call may run answers with a task, then what it installed", async () => {
    const w = await workbench(1);
    const folder = await watcher(w.home, "slow-watch");
    expect(await w.settle("matter_quark_install_folder", { folder })).toMatchObject({
      id: "slow-watch",
      running: true,
    });
  });

  test("a quark copied from an example installs from its folder and updates in place, while the other quark runs on", async () => {
    const w = await workbench();
    const folder = await watcher(w.home, "deploy-watch");
    const installed = await w.call("matter_quark_install_folder", { folder });
    expect(installed).toMatchObject({
      id: "deploy-watch",
      running: true,
      source: { kind: "folder", path: folder },
      tools: ["matter_deploy-watch_checks"],
      views: { main: { title: "Watch" } },
      // An agent outside Matter, whose client may keep the tools it listed.
      reach: reachNew(false),
    });
    await expect.poll(() => w.checks("deploy-watch")).toMatchObject([{ ok: true }]);
    // Installed again with nothing changed, it says so rather than seeming to restart.
    const again = await w.call("matter_quark_install_folder", { folder });
    expect(again.guidance).toEqual(expect.any(String));
    expect(again.reach).toBeUndefined();
    // A crash's stack names the quark's own files as they are in its folder.
    const [built] = (await loadInstalledQuarks(w.home)).filter(
      (quark) => quark.manifest.id === "deploy-watch",
    );
    const own = join(built?.directory ?? "", "matter");
    const sources = await Promise.all(
      (await readdir(own))
        .filter((file) => file.endsWith(".mjs.map"))
        .map(async (file) => JSON.parse(await readFile(join(own, file), "utf8")).sources),
    );
    expect(sources.flat()).toContain("src/index.ts");

    await editCheck(folder, "Watching the deploy");
    const updated = await w.callFollowing("matter_quark_install_folder", { folder });
    expect(updated).toMatchObject({ running: true, reach: reachNew(true) });
    expect(updated.guidance).toBeUndefined();
    // The new code's check comes first, and the checks from before the update are kept.
    await expect
      .poll(() => w.checks("deploy-watch"))
      .toMatchObject([
        { note: "Watching the deploy" },
        { note: expect.not.stringMatching(/^Watching the deploy$/) },
      ]);
    expect([...w.seen]).toEqual(["ready"]);
  });

  test("a package built the same from another source starts nothing again: its source is the new one, and the agent hears that, and that its allowed actions are off again", async () => {
    const w = await workbench(undefined, { keptBuilds: true });
    const first = await watcher(w.home, "moved-watch");
    expect(await w.call("matter_quark_install_folder", { folder: first })).toMatchObject({
      running: true,
    });
    const moved = join(w.root, "moved-watch");
    await cp(first, moved, { recursive: true });
    w.answers.push({ decision: "confirmed" });
    const switched = await w.settle("matter_quark_install_folder", {
      folder: moved,
      replace: true,
    });
    expect(switched).toMatchObject({ running: true, source: { kind: "folder", path: moved } });
    // What Matter shows of it, and an agent reads, is where it comes from now.
    const shown = w.host.state.quarks.find((quark) => quark.manifest.id === "moved-watch");
    expect(shown?.source).toEqual({ kind: "folder", path: moved });
    expect(await w.call("matter_quarks", { quark: "moved-watch" })).toMatchObject({
      source: { kind: "folder", path: moved },
    });
    // Its words aren't those of the same folder built again.
    const again = await w.call("matter_quark_install_folder", { folder: moved });
    expect(again.guidance).toEqual(expect.any(String));
    expect(switched.guidance).toEqual(expect.any(String));
    expect(switched.guidance).not.toBe(again.guidance);
    // A replacement leaves its allowed actions off: the answer says so.
    expect(switched.guidance).toContain("allowed actions");
    expect([...w.seen]).toEqual(["ready"]);
  });

  test("from a marketplace, it does what the person does there, reading the commit while the person decides", async () => {
    const w = await workbench(undefined, { keptBuilds: true });
    const work = join(w.root, "work");
    const url = join(w.root, "quarks.git");
    execFileSync("git", ["init", "-q", "-b", "main", work]);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
    await cp(await watcher(w.root, "watch"), join(work, "watch"), { recursive: true });
    await writeFile(join(work, "watch", "README.md"), "# Watch\n");
    await mkdir(join(work, "watch", "screenshots"));
    await writeFile(join(work, "watch", "screenshots", "1.png"), "png bytes");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
      }).trim();
    git("add", "-A");
    git("commit", "-q", "-m", "Watch");
    git("push", "-q", url, "HEAD:refs/heads/main");
    const commit = git("rev-parse", "HEAD");
    // A marketplace the person accepts lists it.
    w.answers.push({ decision: "confirmed" });
    await expect(w.settle("matter_marketplace_add", { url })).resolves.toEqual({ added: url });
    const listed = await w.call("matter_marketplaces", { marketplace: url });
    expect(listed.quarks).toEqual([
      expect.objectContaining({ id: "watch", source: { url, path: "watch" } }),
    ]);
    const [{ source }] = listed.quarks;
    // Its page, as the window shows it: the README, then each screenshot.
    expect((await w.result("matter_marketplaces", { quark: source })).content).toEqual([
      { type: "text", text: "# Watch\n" },
      { type: "image", mimeType: "image/png", data: Buffer.from("png bytes").toString("base64") },
    ]);
    // While the person decides, the task names the commit's files to read;
    // declined, nothing installs and the copy goes.
    let decide = (_: ConfirmationOutcome) => {};
    w.answers.push(() => new Promise((resolve) => (decide = resolve)));
    const waiting = await w.call("matter_quark_install", source);
    expect(waiting).toMatchObject({ ok: true, status: "waiting", folder: expect.any(String) });
    expect(JSON.parse(await readFile(join(waiting.folder, "quark.json"), "utf8")).id).toBe("watch");
    expect(await w.call("matter_task", { task: waiting.task })).toMatchObject({
      status: "waiting",
      folder: waiting.folder,
    });
    decide({ decision: "cancelled" });
    await expect
      .poll(() => w.call("matter_task", { task: waiting.task }))
      .toMatchObject({
        code: "DECLINED",
      });
    await expect(readdir(waiting.folder)).rejects.toThrow();
    // Accepted, exactly that commit installs.
    w.answers.push({ decision: "confirmed" });
    await expect(w.settle("matter_quark_install", source)).resolves.toMatchObject({
      id: "watch",
      running: true,
      source: { kind: "git", url, path: "watch", commit },
    });
    const after = await w.call("matter_marketplaces", { marketplace: url });
    expect(after.quarks).toEqual([expect.objectContaining({ id: "watch", installed: true })]);
    // Removed once the person accepts; the quark stays installed.
    w.answers.push({ decision: "confirmed" });
    await expect(w.settle("matter_marketplace_remove", { url })).resolves.toEqual({
      removed: url,
    });
    expect(w.asked).toEqual([
      "Add a marketplace?",
      "Install Watch?",
      "Install Watch?",
      "Remove a marketplace?",
    ]);
    const left = await w.call("matter_marketplaces", {});
    expect(left.marketplaces.map((each: { url: string }) => each.url)).not.toContain(url);
    expect(w.host.state.quarks.some((quark) => quark.manifest.id === "watch")).toBe(true);
  });

  test("a folder taking up the data a removed quark left installs only on a replace the person accepts", async () => {
    const w = await workbench(undefined, { keptBuilds: true });
    const folder = await watcher(w.home, "deploy-watch");
    await mkdir(join(w.home, "quarks", "deploy-watch"), { recursive: true });
    await writeFile(join(w.home, "quarks", "deploy-watch", "checks.json"), "[]");
    await expect(w.call("matter_quark_install_folder", { folder })).resolves.toMatchObject({
      ok: false,
      code: "QUARK_DATA_KEPT",
    });
    w.answers.push({ decision: "confirmed" });
    await expect(
      w.settle("matter_quark_install_folder", { folder, replace: true }),
    ).resolves.toMatchObject({ id: "deploy-watch", running: true });
    expect(w.asked).toEqual(["Install Watch?"]);
  });

  test("a refusal names what to fix and leaves nothing installed", async () => {
    const w = await workbench();
    const before = await readdir(join(w.home, "packages"));
    const refuse = async (folder: string, code: string) => {
      const answer = await w.call("matter_quark_install_folder", { folder });
      expect(answer).toMatchObject({ ok: false, code });
      expect(await readdir(join(w.home, "packages"))).toEqual(before);
      expect((await loadInstalledQuarks(w.home)).map((quark) => quark.manifest.id)).toEqual([
        "other",
      ]);
      // What the tool said is the report, which the agent reads whole.
      return answer as { message: string; report?: string };
    };

    const derived = await watcher(w.home, "derived");
    const manifest = JSON.parse(await readFile(join(derived, "quark.json"), "utf8"));
    await writeFile(join(derived, "quark.json"), JSON.stringify({ ...manifest, renderer: "x" }));
    await refuse(derived, "QUARK_MANIFEST_INVALID");

    const broken = await watcher(w.home, "broken");
    await writeFile(join(broken, "src/check.ts"), "export const check = (;\n");
    expect((await refuse(broken, "QUARK_BUILD_FAILED")).report).toContain("check.ts");

    // Code that parses but doesn't type-check is refused too, at its file and
    // line, also in a folder with no tsconfig.json of its own.
    const mistyped = await watcher(w.home, "mistyped");
    await rm(join(mistyped, "tsconfig.json"));
    await writeFile(
      join(mistyped, "src/check.ts"),
      "export async function check(_signal: AbortSignal) {\n  return { ok: true, note: 42 };\n}\n",
    );
    expect((await refuse(mistyped, "QUARK_BUILD_FAILED")).report).toMatch(
      /src\/\w+\.ts\(\d+,\d+\): error TS\d+/,
    );

    // Every problem at once: its fields and the parts its files make.
    const many = await watcher(w.home, "many");
    const written = JSON.parse(await readFile(join(many, "quark.json"), "utf8"));
    await writeFile(
      join(many, "quark.json"),
      JSON.stringify({ ...written, id: "window", notes: "x" }),
    );
    await rm(join(many, "ui"), { recursive: true });
    const problems = (await refuse(many, "QUARK_MANIFEST_INVALID")).report;
    for (const named of ['"window"', "notes", "ui/index.tsx"]) expect(problems).toContain(named);
    expect(await refuse(join(w.home, "workshop", "nowhere"), "NO_SUCH_FOLDER")).toMatchObject({
      report: expect.stringContaining(join(w.home, "workshop", "nowhere")),
      guidance: expect.stringContaining("absolute path"),
    });

    const taken = await watcher(w.home, "other");
    expect(await refuse(taken, "QUARK_ID_TAKEN")).toMatchObject({
      guidance: expect.stringContaining("replace"),
    });
  });

  test("replacing a quark installed from elsewhere waits for the person, and its allowed actions start off", async () => {
    const w = await workbench(undefined, { keptBuilds: true });
    const [other] = await loadInstalledQuarks(w.home);
    if (!other) throw new Error("Missing fixture");
    await w.switches.set(other.installation, "send", true);
    const allowed = { [other.installation]: { send: true } };
    const folder = await watcher(w.home, "other");

    w.answers.push({ decision: "cancelled", note: "Keep the one I have" });
    expect(await w.settle("matter_quark_install_folder", { folder, replace: true })).toMatchObject({
      ok: false,
      code: "DECLINED",
      userNote: "Keep the one I have",
    });
    expect(await loadInstalledQuarks(w.home)).toMatchObject([
      { installation: other.installation, source: other.source },
    ]);
    expect(w.switches.current.installations).toEqual(allowed);

    // Accepted, the folder's quark takes its place in the same installation,
    // with none of the old code's allowed actions.
    w.answers.push({ decision: "confirmed" });
    expect(await w.settle("matter_quark_install_folder", { folder, replace: true })).toMatchObject({
      id: "other",
      running: true,
      source: { kind: "folder", path: folder },
      // Said on every replacement, as the card left them.
      guidance: expect.stringContaining("all its allowed actions are off"),
    });
    expect(await loadInstalledQuarks(w.home)).toMatchObject([
      { installation: other.installation, source: { kind: "folder", path: folder } },
    ]);
    expect(w.switches.current.installations).toEqual({});
    expect(w.asked).toHaveLength(2);

    // Installed again from that folder, it updates without asking, and what
    // the person allowed since stays.
    await w.switches.set(other.installation, "send", true);
    await editCheck(folder, "Edited");
    expect(await w.call("matter_quark_install_folder", { folder, replace: true })).toMatchObject({
      running: true,
    });
    expect(w.asked).toHaveLength(2);
    expect(w.switches.current.installations).toEqual(allowed);
  });

  test("an agent removes a quark only once the person confirms, and its data stays", async () => {
    const w = await workbench();
    const folder = await watcher(w.home, "attempt");
    expect(await w.call("matter_quark_install_folder", { folder })).toMatchObject({
      running: true,
    });
    const installed = async () =>
      (await loadInstalledQuarks(w.home)).map((quark) => quark.manifest.id).sort();

    w.answers.push({ decision: "cancelled", note: "Keep it for now" });
    expect(await w.settle("matter_quark_remove", { quark: "attempt" })).toMatchObject({
      ok: false,
      code: "DECLINED",
      userNote: "Keep it for now",
    });
    expect(await installed()).toEqual(["attempt", "other"]);

    w.answers.push({ decision: "confirmed" });
    expect(await w.settle("matter_quark_remove", { quark: "attempt" })).toEqual({
      removed: "attempt",
    });
    expect(await installed()).toEqual(["other"]);
    expect(
      JSON.parse(await readFile(join(w.home, "quarks", "attempt", "watch.json"), "utf8")),
    ).toMatchObject({ version: 1, data: { checks: [{ ok: true }] } });

    // Nothing left to remove: nobody is asked.
    expect(await w.call("matter_quark_remove", { quark: "attempt" })).toMatchObject({
      code: "UNKNOWN_QUARK",
    });
    expect(w.asked).toEqual([expect.stringContaining("Watch"), expect.stringContaining("Watch")]);
    // Each card names the agent that asked.
    expect(w.callers).toEqual([{ kind: "outside" }, { kind: "outside" }]);

    // While the person decides, the quark is removed and installed again, the
    // same package from the same folder: the dialog showed the first installation, so
    // the second stays. Each install takes up the data the removed one left,
    // which the person accepts.
    const again = await watcher(w.home, "attempt");
    w.answers.push({ decision: "confirmed" });
    expect(
      await w.settle("matter_quark_install_folder", { folder: again, replace: true }),
    ).toMatchObject({
      running: true,
    });

    w.answers.push(async () => {
      const [shown] = (await loadInstalledQuarks(w.home)).filter(
        (quark) => quark.manifest.id === "attempt",
      );
      if (!shown) throw new Error("Missing fixture");
      await w.change(() => removeQuark(w.home, identityOf(shown)));
      w.answers.push({ decision: "confirmed" });
      expect(
        await w.settle("matter_quark_install_folder", { folder: again, replace: true }),
      ).toMatchObject({ running: true });
      const replacement = (await loadInstalledQuarks(w.home)).find(
        (quark) => quark.manifest.id === "attempt",
      );
      expect(replacement).toMatchObject({ revision: shown.revision, source: shown.source });
      expect(replacement?.installation).not.toBe(shown.installation);
      return { decision: "confirmed" };
    });
    expect(await w.settle("matter_quark_remove", { quark: "attempt" })).toMatchObject({
      ok: false,
      code: "QUARK_CHANGED",
    });
    expect(await installed()).toEqual(["attempt", "other"]);
  });

  test("the type check counts the declaration files the quark's tsconfig includes", async () => {
    const w = await workbench();
    const folder = await watcher(w.home, "declared");
    // A name only a declaration file beside the code declares, as a module's types can be.
    await writeFile(
      join(folder, "src/globals.d.ts"),
      "declare const BUILD_NOTE: string | undefined;\n",
    );
    await writeFile(
      join(folder, "src/check.ts"),
      'export async function check(_signal: AbortSignal) {\n  return { ok: true, note: typeof BUILD_NOTE === "string" ? BUILD_NOTE : "declared" };\n}\n',
    );
    expect(await w.call("matter_quark_install_folder", { folder })).toMatchObject({
      running: true,
    });
  });

  test("a quark that draws no glyph of its own gets a plain one", async () => {
    const w = await workbench();
    const folder = await watcher(w.home, "plain");
    await rm(join(folder, "icon.svg"));
    expect(await w.call("matter_quark_install_folder", { folder })).toMatchObject({
      running: true,
    });
    const [installed] = (await loadInstalledQuarks(w.home)).filter(
      (quark) => quark.manifest.id === "plain",
    );
    const icon = await readFile(
      join(installed?.directory ?? "", installed?.manifest.icon ?? ""),
      "utf8",
    );
    expect(icon).toMatch(/^<svg [^>]*viewBox="0 0 24 24"/);
  });

  test("one that builds but doesn't start answers with its startup error", async () => {
    const w = await workbench(undefined, { keptBuilds: true });
    const folder = await watcher(w.home, "failing");
    const index = join(folder, "src/index.ts");
    await writeFile(
      index,
      (await readFile(index, "utf8")).replace(
        "const quark = yield* Quark;",
        'const quark = yield* Quark; return yield* Effect.die(new Error("No config yet"));',
      ),
    );
    const answer = await w.call("matter_quark_install_folder", { folder });
    expect(answer).toMatchObject({ ok: false, code: "QUARK_START_FAILED" });
    expect(answer.message).toContain("No config yet");
  });

  test("a failed quark that starts again on the same package isn't said to have changed nothing", async () => {
    const w = await workbench(undefined, { keptBuilds: true });
    const folder = await watcher(w.home, "flaky");
    const index = join(folder, "src/index.ts");
    // It fails while a file outside its package is there, as a missing setting would.
    await writeFile(
      index,
      (await readFile(index, "utf8")).replace(
        "const quark = yield* Quark;",
        'const quark = yield* Quark; if ((yield* Effect.promise(() => import("node:fs"))).existsSync(quark.dataDir + "/broken")) return yield* Effect.die(new Error("Broken for now"));',
      ),
    );
    await mkdir(join(w.home, "quarks", "flaky"), { recursive: true });
    await writeFile(join(w.home, "quarks", "flaky", "broken"), "");
    // Data there before it was ever installed is taken up only on the person's yes.
    w.answers.push({ decision: "confirmed" });
    expect(await w.settle("matter_quark_install_folder", { folder, replace: true })).toMatchObject({
      code: "QUARK_START_FAILED",
    });
    await rm(join(w.home, "quarks", "flaky", "broken"));
    const again = await w.call("matter_quark_install_folder", { folder });
    expect(again).toMatchObject({ running: true });
    expect(again.guidance).toBeUndefined();
  });

  test("a quark the person turned off installs without running, and says why", async () => {
    const w = await workbench(undefined, { keptBuilds: true });
    const folder = await watcher(w.home, "quiet");
    await w.call("matter_quark_install_folder", { folder });
    await w.change(() => setQuarkEnabled(w.home, "quiet", false));
    await editCheck(folder, "Still off");
    await expect(w.call("matter_quark_install_folder", { folder })).resolves.toMatchObject({
      running: false,
      guidance: expect.any(String),
    });
  });

  test("an install cancelled before it starts builds nothing", async () => {
    const w = await workbench();
    const folder = await watcher(w.home, "cancelled");
    const before = await readdir(join(w.home, "packages"));
    const aborted = new AbortController();
    aborted.abort();
    await expect(w.install({ folder, replace: false }, aborted.signal)).rejects.toThrow();
    expect(await readdir(join(w.home, "packages"))).toEqual(before);
  });

  test("the guide points at the workshop", async () => {
    const w = await workbench();
    // Its index first, building a quark from the starter its first topic.
    const index = await w.text("matter_quark_guide", {});
    // 1,600 until the subagents topic's line (2026-11-30), what every start's
    // answer carried before.
    expect(Buffer.byteLength(index, "utf8")).toBeLessThanOrEqual(1_650);
    expect(index.split("\n").find((line) => line.startsWith("- "))).toMatch(/^- build: /);
    expect(await w.text("matter_quark_guide", { topic: "build" })).toContain(
      join(w.home, "workshop"),
    );
    expect(await w.text("matter_quark_guide", { topic: "checking" })).toContain(
      "QUARK_START_FAILED",
    );
  });
});
