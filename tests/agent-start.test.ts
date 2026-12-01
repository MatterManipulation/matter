import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import type { Problem } from "../src/sdk/errors.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { agentOn } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

/** Matter's agent as main runs it: the real agent process, built, in `home`,
 * with no engine on this computer. */
async function realAgent(home: string) {
  const folder = resolve("artifacts", `agent-start-${randomUUID()}`);
  onTestFinished(() =>
    Effect.runPromise(
      removeTree(folder).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );
  await build({
    entryPoints: [resolve("src/agent/agent-process.ts")],
    outfile: join(folder, "agent-process.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
  });
  // It runs the person's own engine where it finds one: this machine's are
  // kept out of its PATH and home folder, so it finds none.
  const { PATH, HOME } = process.env;
  process.env.PATH = "/usr/bin:/bin";
  process.env.HOME = home;
  onTestFinished(() => {
    for (const [name, value] of Object.entries({ PATH, HOME }))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
  const agent = await agentOn({ home, entry: join(folder, "agent-process.mjs") });
  onTestFinished(() => agent.close());
  return agent;
}

test("a first engine choice that cannot open the conversation tells the window why and how to recover", async () => {
  const home = await tempFolder("agent-start");
  // A folder where the conversation's file should be: it can't be read at all.
  await mkdir(join(home, "agent", "transcript.jsonl"), { recursive: true });
  const agent = await realAgent(home);
  let stopped: Problem | undefined;
  agent.subscribe((event) => {
    if (event.type === "ended") stopped = event.problem;
  });
  await agent.request({ type: "open" });
  // The choice is saved but the conversation can't move onto it: its answer is that failure.
  expect(await agent.request({ type: "choose", engine: "codex" })).toMatchObject({ ok: false });
  // The person reads that a file can't be read; which one is the report's.
  await expect.poll(() => stopped).toMatchObject({ code: "HOME_FILE_UNREADABLE" });
  expect(`${stopped?.message} ${stopped?.guidance ?? ""}`).not.toContain("transcript.jsonl");
});

test("how agents work is saved for every agent, and the engine in Matter's agent's conversation, once the window chose them", async () => {
  const home = await tempFolder("agent-start");
  const agent = await realAgent(home);
  await agent.request({ type: "open" });
  await agent.request({ type: "choose", engine: "codex" });
  expect(await agent.request({ type: "set-access", access: "asks" })).toEqual({ ok: true });
  const read = (name: string) => async () =>
    JSON.parse(await readFile(join(home, "agent", name), "utf8")) as unknown;
  await expect.poll(read("settings.json")).toEqual({ access: "asks" });
  await expect.poll(read("engine.json")).toEqual({ engine: "codex" });
  await expect.poll(() => agent.currentView()?.access).toBe("asks");
});

test("Matter's agent moved to another engine takes its mode there with no more access, and draws no line before that engine takes the conversation up", async () => {
  const home = await tempFolder("agent-start");
  // The person had Claude plan; Codex was in full access once.
  await mkdir(join(home, "agent"));
  for (const [engine, mode] of [
    ["claude", "plan"],
    ["codex", "agent-full-access"],
  ] as const)
    await writeFile(
      join(home, "agent", `session.${engine}.json`),
      JSON.stringify({ origin: { kind: "fresh" }, choices: {}, mode }),
    );
  // Claude answered before.
  const conversation = join(home, "agent", "transcript.jsonl");
  await writeFile(
    conversation,
    [
      {
        kind: "user",
        id: "u1",
        at: 1,
        text: "Plan a trip",
        delivery: { state: "accepted", turn: "t1" },
      },
      { kind: "agent", id: "a1", at: 2, turn: "t1", text: "Lisbon.", engine: "claude" },
      { kind: "turn", id: "t1", at: 3, outcome: "completed", engine: "claude" },
    ]
      .map((record) => `${JSON.stringify(record)}\n`)
      .join(""),
  );
  const agent = await realAgent(home);
  await agent.request({ type: "open" });
  await agent.request({ type: "choose", engine: "claude" });
  await expect.poll(() => agent.currentView()?.session?.engine).toBe("claude");
  await agent.request({ type: "choose", engine: "codex" });
  await expect.poll(() => agent.currentView()?.session?.engine).toBe("codex");
  const codex = JSON.parse(await readFile(join(home, "agent", "session.codex.json"), "utf8")) as {
    mode?: string;
  };
  expect(codex.mode).toBe("plan");
  // Codex isn't set up, so it hasn't taken the conversation up: no line says it has.
  await expect.poll(() => agent.currentView()?.session?.connection.state).toBe("needsSetup");
  const kinds = (await readFile(conversation, "utf8"))
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { kind: string }).kind);
  expect(kinds).not.toContain("switch");
});

test("a quick answer fails as unavailable, not as a bug, while Matter's preferences can't be read", async () => {
  const home = await tempFolder("agent-start");
  await writeFile(join(home, "agent-preferences.json"), "{ half-written");
  const agent = await realAgent(home);
  await expect(
    agent.generate(
      "installation",
      "Code",
      { prompt: "Name it", schema: { type: "string" }, purpose: "Title" },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "GENERATE_UNAVAILABLE" });
});

test("the agent process answers what the person did to a computer: Remove's stop and its end, Turn off and on, at once with nothing there", async () => {
  const agent = await realAgent(await tempFolder("agent-computer-acts"));
  const computer = "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f";
  // Bounded well under what main waits before giving up on it.
  for (const act of ["count", "stop", "removed", "off", "on"] as const)
    expect(
      await agent.run(
        agent.service.computerHelpers(computer, act).pipe(Effect.timeoutOption("5 seconds")),
      ),
      act,
    ).toEqual(Option.some(0));
});

test("a choice is answered once Matter's conversation is on that engine, which the window already sees", async () => {
  const home = await tempFolder("agent-start");
  const agent = await realAgent(home);
  await agent.request({ type: "open" });
  expect(await agent.request({ type: "choose", engine: "codex" })).toEqual({
    ok: true,
    picked: "applied",
  });
  // The view that says so came before the answer: no wait for it.
  expect(agent.currentView()?.session?.engine).toBe("codex");
  expect(JSON.parse(await readFile(join(home, "agent", "engine.json"), "utf8"))).toEqual({
    engine: "codex",
  });
});

test.skipIf(process.platform === "win32")(
  "a choice that can't be saved is answered with why, and the conversation stays where it was",
  async () => {
    const home = await tempFolder("agent-start");
    // The folder the choice is saved in takes no files.
    await mkdir(join(home, "agent"), { mode: 0o500 });
    onTestFinished(() => chmod(join(home, "agent"), 0o700));
    const agent = await realAgent(home);
    await agent.request({ type: "open" });
    const answer = await agent.request({ type: "choose", engine: "codex" });
    expect(answer).toMatchObject({ ok: false, problem: { code: "AGENT_ENGINE_NOT_SAVED" } });
    expect(agent.currentView()?.session ?? null).toBeNull();
  },
);

test("a second choice sent before the first is answered: both are answered, in order, and the later one is where the conversation ends", async () => {
  const home = await tempFolder("agent-start");
  const agent = await realAgent(home);
  await agent.request({ type: "open" });
  const answered: string[] = [];
  const pick = (engine: "claude" | "codex") =>
    agent.request({ type: "choose", engine }).then((answer) => {
      answered.push(engine);
      return answer;
    });
  const [first, second] = await Promise.all([pick("claude"), pick("codex")]);
  // The first went onto its engine, or was replaced before it could: either way, said.
  expect(first).toMatchObject({ ok: true });
  expect(["applied", "superseded"]).toContain(first.ok ? first.picked : undefined);
  expect(second).toEqual({ ok: true, picked: "applied" });
  expect(answered).toEqual(["claude", "codex"]);
  expect(agent.currentView()?.session?.engine).toBe("codex");
  expect(JSON.parse(await readFile(join(home, "agent", "engine.json"), "utf8"))).toEqual({
    engine: "codex",
  });
});
