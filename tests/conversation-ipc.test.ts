import { execFileSync } from "node:child_process";
import { watch } from "node:fs";
import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import { expect, onTestFinished, test } from "vitest";
import { workshopOf } from "../src/home/conversation-files.ts";
import { saveHelper } from "../src/home/helpers.ts";
import { Home } from "../src/home/home.ts";
import type { HomeFiles } from "../src/home/home-files.ts";
import { saveDescriptor } from "../src/home/quark-agents.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { Router } from "../src/quark-host/router.ts";
import type {
  ConversationAddress,
  HelperConversation,
  OwnConversation,
} from "../src/sdk/conversations.ts";
import { Agent } from "../src/server/agent.ts";
import {
  makeFolderListings,
  registerConversationIpc,
} from "../src/server/conversation-handlers.ts";
import { OpenDesk } from "../src/server/desks.ts";
import { doorCalls } from "./door-calls.ts";
import { homeFilesOn, inHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const INSTALLATION = "5d6f8c1e-2b3a-4c5d-9e8f-0a1b2c3d4e5f";
const RECORD = "a".repeat(32);
const SIDE = "b".repeat(32);

/** Main's handlers over a home of the test's own, called as Matter's page
 * calls them: the side questions open are `sideFolder`'s, and Run and Open
 * say what they were asked. */
async function conversations(
  given: {
    sideFolder?: (side: OwnConversation) => string | undefined;
    /** Each process main starts, and what is called once it has ended. */
    track?: (pid: number) => () => void;
  } = {},
) {
  const home = await tempFolder("conversation-ipc");
  const ran: [code: string, folder: string][] = [];
  const opened: string[] = [];
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Layer.succeed(Home, { path: home }),
      homeFilesOn(home),
      Layer.succeed(ProcessLedger, ledgerOf(given.track ?? (() => () => {}))),
      Layer.succeed(Router, {
        runShell: (code: string, folder: string) =>
          Effect.sync(() => void ran.push([code, folder])),
      } as unknown as Router["Service"]),
      Layer.succeed(Agent, {
        sideFolder: (side: OwnConversation) => Effect.sync(() => given.sideFolder?.(side)),
      } as unknown as Agent["Service"]),
      Layer.succeed(OpenDesk, {
        file: (path) => Effect.sync(() => void opened.push(path)),
        showInFolder: () => Effect.void,
        link: () => Effect.succeed(undefined),
      }),
    ),
  );
  const scope = Effect.runSync(Scope.make());
  onTestFinished(async () => {
    await runtime.runPromise(Scope.close(scope, Exit.void));
    await runtime.dispose();
  });
  const [answering, listings] = await runtime.runPromise(
    Effect.all([
      doorCalls<Home | HomeFiles | Agent | Router | ProcessLedger | OpenDesk>(() => {}),
      makeFolderListings(workshopOf(home)),
    ]).pipe(Scope.provide(scope)),
  );
  registerConversationIpc(answering.answer, listings);
  const call = <T>(channel: string, ...args: unknown[]) =>
    answering.call(channel, ...args) as Promise<T>;
  return { home, ran, opened, call };
}

test("Run goes to the folder its conversation's agent works in, which main reads from the address: Matter's workshop, a quark's agent's own folder, a side question's, a helper's parent's or its own copy", async () => {
  const works = await tempFolder("works");
  const asked = await tempFolder("asked");
  const { home, ran, call } = await conversations({
    sideFolder: (side) => (side.kind === "side" && side.side === SIDE ? asked : undefined),
  });
  await inHome(
    home,
    saveDescriptor(
      home,
      INSTALLATION,
      "helper",
      { name: "Helper", engine: "claude", folder: works },
      RECORD,
    ),
  );
  const quark = { kind: "quark", installation: INSTALLATION, key: "helper", record: RECORD };
  await call("matter.runShell", "pwd", { kind: "matter" });
  await call("matter.runShell", "pwd", quark);
  await call("matter.runShell", "pwd", { kind: "side", side: SIDE });
  // A helper works in its parent's folder.
  const helper = (parent: unknown) => ({ kind: "helper", parent, helper: "d".repeat(32) });
  await call("matter.runShell", "pwd", helper({ kind: "matter" }));
  await call("matter.runShell", "pwd", helper(quark));
  // Or in the copy its record names.
  const copied = { ...helper(quark), helper: "e".repeat(32) } as HelperConversation;
  const copy = { id: "copy-1", folder: await tempFolder("copy"), label: "code/review" };
  await inHome(home, saveHelper(home, copied, { call: "c1", description: "Review", copy }));
  await call("matter.runShell", "pwd", copied);
  expect(ran).toEqual([
    ["pwd", workshopOf(home)],
    ["pwd", works],
    ["pwd", asked],
    ["pwd", workshopOf(home)],
    ["pwd", works],
    ["pwd", copy.folder],
  ]);
});

test("Run in a conversation that is gone runs nothing, and nothing stands in for its folder", async () => {
  const { home, ran, call } = await conversations();
  await inHome(
    home,
    saveDescriptor(
      home,
      INSTALLATION,
      "helper",
      { name: "Helper", engine: "claude", folder: await tempFolder("works") },
      RECORD,
    ),
  );
  const gone: ConversationAddress[] = [
    // The agent was made again under its key: another life, another record.
    { kind: "quark", installation: INSTALLATION, key: "helper", record: "c".repeat(32) },
    { kind: "quark", installation: INSTALLATION, key: "never", record: RECORD },
    // A side question that closed.
    { kind: "side", side: SIDE },
    // A helper of a life that is gone.
    {
      kind: "helper",
      parent: { kind: "quark", installation: INSTALLATION, key: "never", record: RECORD },
      helper: "d".repeat(32),
    },
  ];
  // A failure crosses to the window as data, with its code.
  for (const owner of gone)
    expect(await call("matter.runShell", "pwd", owner)).toMatchObject({
      matterFailure: true,
      code: "AGENT_GONE",
    });
  expect(ran).toEqual([]);
});

test("a conversation's files open only inside its agent's folder", async () => {
  const works = await tempFolder("works");
  await mkdir(join(works, "src"));
  await writeFile(join(works, "src", "main.ts"), "");
  const { home, opened, call } = await conversations();
  await inHome(
    home,
    saveDescriptor(
      home,
      INSTALLATION,
      "helper",
      { name: "Helper", engine: "claude", folder: works },
      RECORD,
    ),
  );
  const owner = { kind: "quark", installation: INSTALLATION, key: "helper", record: RECORD };
  const file = join(works, "src", "main.ts");
  expect(await call("matterAgent.files.open", owner, file)).toEqual({ ok: true });
  expect(opened).toEqual([await realpath(file)]);
  // The folder above it is there, and isn't the conversation's.
  expect(await call("matterAgent.files.open", owner, join(works, ".."))).toMatchObject({
    ok: false,
    problem: { code: "FILE_OUTSIDE" },
  });
  expect(opened).toHaveLength(1);
});

test("Matter's own chat finds the person's things in its workshop, never Matter's examples or packages", async () => {
  const { home, call } = await conversations();
  const workshop = workshopOf(home);
  for (const path of ["examples/notes.md", "node_modules/x/notes.md", "bakery/notes.md"]) {
    await mkdir(join(workshop, path, ".."), { recursive: true });
    await writeFile(join(workshop, path), "x");
  }
  expect(await call("matterAgent.files.find", { kind: "matter" }, "notes")).toMatchObject({
    ok: true,
    entries: [{ path: "bakery/notes.md", folder: false }],
  });
});

test("typing after `@` reuses the folder listing; a new `@` reads fresh and sees new files", async () => {
  const { home, call } = await conversations();
  const workshop = workshopOf(home);
  await mkdir(join(workshop, "bakery"), { recursive: true });
  await writeFile(join(workshop, "bakery", "sourdough.md"), "x");
  expect(await call("matterAgent.files.find", { kind: "matter" }, "")).toMatchObject({
    ok: true,
    entries: expect.arrayContaining([{ path: "bakery/sourdough.md", folder: false }]),
  });
  await writeFile(join(workshop, "bakery", "brioche.md"), "x");
  expect(await call("matterAgent.files.find", { kind: "matter" }, "brioche")).toMatchObject({
    ok: true,
    entries: [],
  });
  expect(await call("matterAgent.files.find", { kind: "matter" }, "")).toMatchObject({
    ok: true,
    entries: expect.arrayContaining([{ path: "bakery/brioche.md", folder: false }]),
  });
  expect(await call("matterAgent.files.find", { kind: "matter" }, "brioche")).toMatchObject({
    ok: true,
    entries: [{ path: "bakery/brioche.md", folder: false }],
  });
});

// The slow Git is a shell script, which Windows doesn't run as `git`.
test
  .skipIf(process.platform === "win32")
  .each(process.platform === "darwin" ? ["git", "/usr/bin/git"] : ["git"])(
  "a fresh `@` search in the same conversation ends the older one, its Git with it, before it starts (%s)",
  async (git) => {
    const owned: number[] = [];
    const ended: number[] = [];
    const { home, call } = await conversations({
      track: (pid) => {
        owned.push(pid);
        return () => void ended.push(pid);
      },
    });
    const workshop = workshopOf(home);
    await mkdir(join(workshop, "bakery"), { recursive: true });
    await writeFile(join(workshop, "bakery", "plan for may.md"), "Rye");
    const real =
      git === "git" ? execFileSync("sh", ["-c", "command -v git"]).toString().trim() : git;
    // Initialize with the git under test so a cold /usr/bin/git shim on a fresh
    // macOS VM does not spend the timed search's 2 s budget on first-run startup.
    execFileSync(real, ["init", "-q"], { cwd: workshop });
    // A Git that takes its time the first time it is asked, and is Git after.
    const bin = await tempFolder("slow-git");
    await writeFile(
      join(bin, "git"),
      `#!/bin/sh\nif [ ! -e "${bin}/asked" ]; then : > "${bin}/asked"; exec sleep 60; fi\nexec "${real}" "$@"\n`,
    );
    await chmod(join(bin, "git"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    onTestFinished(() => {
      process.env.PATH = path;
    });
    // A recorded PID can precede the wrapper's first-call marker on macOS.
    const started = Promise.withResolvers<void>();
    const watcher = watch(bin, (_event, filename) => {
      if (filename === "asked") started.resolve();
    });
    watcher.once("error", started.reject);
    onTestFinished(() => watcher.close());
    const first = call("matterAgent.files.find", { kind: "matter" }, "pl");
    await started.promise;
    const second = await call("matterAgent.files.find", { kind: "matter" }, "");
    expect(await first).toMatchObject({ ok: false });
    expect(ended).toContain(owned[0]);
    expect(second).toMatchObject({
      ok: true,
      entries: expect.arrayContaining([{ path: "bakery/plan for may.md", folder: false }]),
    });
    expect(second).not.toHaveProperty("tooLarge");
  },
);
