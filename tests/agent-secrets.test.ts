import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import type { InstalledQuark } from "../src/home/registry.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import {
  type Caller,
  MATTER_AGENT,
  outsideCaller,
  quarkCaller,
  requestCallerFor,
} from "../src/quark-host/callers.ts";
import { askedIn } from "../src/sdk/confirmations.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { makeAgentSecrets } from "../src/server/agent-secrets.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import { runOnHome } from "./home.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

/** What the person types into the card. */
const VALUE = "ghp_what-the-person-typed";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Matter's secret card without Electron, wired as main wires it: the fixture
 * quark running, main's store and waiting queue, and Matter's tools answering
 * as they do on the MCP endpoint. */
async function secretBench(
  options: {
    /** Holds each save until it settles, as a slow disk would. */
    saving?: Promise<void>;
    entered?: () => void;
    /** Holds each save after its value is written, before it returns. */
    written?: Promise<void>;
    committed?: () => void;
  } = {},
) {
  const root = await tempFolder("agent-secrets");
  const { home, installed: first } = await fixture(root);
  const run = Effect.runPromiseWith(
    await runOnHome(home, QuarkSecrets.layer)(Effect.context<QuarkSecrets>()),
  );
  const store = await run(QuarkSecrets);
  let installed: readonly InstalledQuark[] = first;
  const host = testHost(first, home, {
    async secrets({ installation }, request, signal) {
      if (request.action === "get")
        return run(store.get(installation, request.key), { signal: signal });
      if (request.action === "set") await run(store.set(installation, request.key, request.value));
      else await run(store.delete(installation, request.key));
      return undefined;
    },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  const queue = confirmationQueue();
  const secrets = await Effect.runPromise(
    makeAgentSecrets({
      installed: Effect.sync(() => installed),
      store: (secret, value) =>
        Effect.gen(function* () {
          options.entered?.();
          yield* Effect.promise(async () => options.saving);
          yield* store.set(secret.installation, secret.key, value);
          options.committed?.();
          yield* Effect.promise(async () => options.written);
          host.secretSet(secret, secret.key);
        }),
    }),
  );
  // Each quark agent in the life its record says.
  const describeAgent = () =>
    Effect.succeed({ record: "life-1", quark: { id: "projects", title: "Projects" }, name: "Ada" });
  const tools = testTools(home, {
    host,
    main: {
      secrets: (request, signal, turns, asker) =>
        Effect.runPromise(
          secrets
            .ask(request, { ...(turns ? { turns } : {}), ...(asker ? { asker } : {}) })
            .pipe(Effect.provideService(Confirmations, queue.service)),
          { signal },
        ),
    },
  });
  cleanups.push(() => tools.dispose());
  const { tasks } = tools;
  const request = { ...agentRequest(), asker: Effect.succeed({ kind: "outside" as const }) };
  const text = (result: CallToolResult) => (result.content[0] as { text: string }).text;
  return {
    home,
    queue,
    /** Asks the person for one of the fixture's secrets, as an agent outside
     * Matter does, or the agent `caller` names, as Matter's endpoint names it. */
    async ask(key: string, caller: Caller = outsideCaller("s1")) {
      return text(
        await tools.call(
          MATTER_TOOLS.secretRequest,
          { quark: "fixture", key },
          { ...request, caller, asker: requestCallerFor(caller, describeAgent) },
        ),
      );
    },
    /** One installed quark's detail, as an agent reads it (`matter_quarks({ quark })`). */
    async quark(id: string) {
      return JSON.parse(text(await tools.call(MATTER_TOOLS.quarks, { quark: id }, request))) as {
        id: string;
        secrets?: string[];
      };
    },
    /** What the agent reads once the task `answer` names ends. */
    async result(answer: string, caller: Caller = outsideCaller("s1")) {
      const { task } = JSON.parse(answer) as { task: string };
      await tasks.ended(task);
      return text(tasks.status(task, caller));
    },
    /** The card waiting now. */
    card() {
      const [card] = queue.snapshot();
      if (!card) throw new Error("No card waits");
      return card;
    },
    /** The quarks main runs now changed, and main tells the requests unless `told` is false. */
    change(next: readonly InstalledQuark[], told = true) {
      installed = next;
      if (told) Effect.runSync(secrets.changed(next));
    },
    first: first[0] as InstalledQuark,
    stored: () => run(store.get(first[0]?.installation ?? "", "token")),
    fixture: (member: string, input: JsonValue = {}) =>
      callNow(host, "fixture", { service: "fixture.workspace", member, input }),
  };
}

/** Every file under `folder`, as text. */
async function everyFileBut(folder: string, kept: string): Promise<string> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const texts = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && !entry.parentPath.startsWith(kept))
      .map((entry) => readFile(join(entry.parentPath, entry.name), "utf8")),
  );
  return texts.join("\n");
}

test("what the person types reaches the quark's store and the quark, and never the agent, the card or a file but its own", async () => {
  const bench = await secretBench();
  const answer = await bench.ask("token");
  expect(JSON.parse(answer)).toMatchObject({ ok: true, status: "waiting" });
  // The card names the quark and asks for exactly that secret, hiding what is typed.
  const card = bench.card();
  expect(card).toMatchObject({
    requester: { id: "fixture", title: "Fixture", installation: bench.first.installation },
    caller: { kind: "outside" },
    input: { secret: true },
  });
  expect(bench.queue.resolve({ id: card.id, decision: "confirmed", inputValue: VALUE })).toBe(true);
  const result = await bench.result(answer);
  expect(JSON.parse(result)).toEqual({ set: "token" });
  await expect(bench.stored()).resolves.toBe(VALUE);
  // The quark heard which key was set, and reads the value itself.
  await expect(bench.fixture("heardSecrets")).resolves.toEqual(["token"]);
  await expect(bench.fixture("getSecret", { key: "token" })).resolves.toBe(VALUE);
  expect(answer + result).not.toContain(VALUE);
  expect(JSON.stringify(bench.queue.snapshot())).not.toContain(VALUE);
  // Matter's home holds it in its secret's file alone: no log, no record, no transcript.
  expect(await everyFileBut(bench.home, join(bench.home, "secrets"))).not.toContain(VALUE);
});

test("the card draws in the conversation of the agent that asked, in Matter; an outside agent's waits on the waiting card alone", async () => {
  const bench = await secretBench();
  await bench.ask("token");
  expect(askedIn(bench.card())).toBeUndefined();
  await bench.ask("database", MATTER_AGENT);
  await bench.ask("postgres:main", quarkCaller({ installation: "projects", key: "ada" }, "life-1"));
  expect(bench.queue.snapshot().map(askedIn)).toEqual([
    undefined,
    { kind: "matter" },
    { kind: "quark", installation: "projects", key: "ada", record: "life-1" },
  ]);
});

test("an agent finds a quark's secrets by key, and one it doesn't declare is refused before the person is asked", async () => {
  const bench = await secretBench();
  expect(await bench.quark("fixture")).toMatchObject({
    id: "fixture",
    secrets: ["postgres:*", "database", "token"],
  });
  // Nor one under a family's prefix that no store could keep, which would fail only at Save.
  for (const key of ["undeclared", "postgres:💥", `postgres:${"x".repeat(200)}`])
    expect(JSON.parse(await bench.ask(key)), key).toMatchObject({
      ok: false,
      code: "SECRET_UNDECLARED",
    });
  expect(bench.queue.snapshot()).toEqual([]);
});

test("one of a family asks with its exact key beside the family's title, so two of it never look alike", async () => {
  const bench = await secretBench();
  await bench.ask("postgres:prod");
  await bench.ask("postgres:dev");
  await bench.ask("token");
  expect(bench.queue.snapshot().map((card) => card.rows.map((row) => row.value))).toEqual([
    ["postgres:prod"],
    ["postgres:dev"],
    [],
  ]);
});

test("a save still writing when its quark is replaced stops, and saves nothing", async () => {
  let release = () => {};
  let entered = () => {};
  const saving = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const bench = await secretBench({
    saving: new Promise((resolve) => (release = resolve)),
    entered,
  });
  const answer = await bench.ask("token");
  bench.queue.resolve({ id: bench.card().id, decision: "confirmed", inputValue: VALUE });
  // The person answered; the save waits on the disk while main replaces the quark.
  await saving;
  bench.change([{ ...bench.first, revision: "f".repeat(64) }]);
  release();
  expect(JSON.parse(await bench.result(answer))).toMatchObject({ code: "QUARK_CHANGED" });
  await expect(bench.stored()).resolves.toBeNull();
});

test("a quark replaced after its save was written tells the agent it changed, never that nothing was saved", async () => {
  let release = () => {};
  let committed = () => {};
  const written = new Promise<void>((resolve) => {
    committed = resolve;
  });
  const bench = await secretBench({
    written: new Promise((resolve) => (release = resolve)),
    committed,
  });
  const answer = await bench.ask("token");
  bench.queue.resolve({ id: bench.card().id, decision: "confirmed", inputValue: VALUE });
  // The value is in the store; the save hasn't returned when main replaces the quark.
  await written;
  bench.change([{ ...bench.first, revision: "f".repeat(64) }]);
  release();
  const told = JSON.parse(await bench.result(answer)) as { code: string; message: string };
  expect(told.code).toBe("QUARK_CHANGED");
  expect(told.message).not.toContain("nothing was saved");
  await expect(bench.stored()).resolves.toBe(VALUE);
});

test.each([
  ["removed", () => []],
  ["replaced", (quark: InstalledQuark) => [{ ...quark, revision: "f".repeat(64) }]],
  [
    "changed to no longer declare it",
    (quark: InstalledQuark) => [{ ...quark, manifest: { ...quark.manifest, secrets: undefined } }],
  ],
])(
  "a quark %s while the person is asked gets nothing, and its card closes",
  async (_what, next) => {
    const bench = await secretBench();
    const answer = await bench.ask("token");
    const { id } = bench.card();
    bench.change(next(bench.first));
    expect(bench.queue.snapshot()).toEqual([]);
    expect(bench.queue.resolve({ id, decision: "confirmed", inputValue: VALUE })).toBe(false);
    expect(JSON.parse(await bench.result(answer))).toMatchObject({
      ok: false,
      code: "QUARK_CHANGED",
    });
    await expect(bench.stored()).resolves.toBeNull();
  },
);

test("an answer that lands after its quark was replaced saves nothing", async () => {
  const bench = await secretBench();
  const answer = await bench.ask("token");
  const { id } = bench.card();
  // Main runs the replacement, and the person answers before the card hears of it.
  bench.change([{ ...bench.first, revision: "f".repeat(64) }], false);
  expect(bench.queue.resolve({ id, decision: "confirmed", inputValue: VALUE })).toBe(true);
  expect(JSON.parse(await bench.result(answer))).toMatchObject({ code: "QUARK_CHANGED" });
  await expect(bench.stored()).resolves.toBeNull();
});

test("the person declining saves nothing and tells the agent, and no note goes with it", async () => {
  const bench = await secretBench();
  const answer = await bench.ask("token");
  const { id } = bench.card();
  // A note would reach the agent as text, the secret maybe in it: Matter takes none.
  expect(bench.queue.resolve({ id, decision: "cancelled", note: "ghp_pasted-here" })).toBe(false);
  expect(bench.queue.resolve({ id, decision: "cancelled" })).toBe(true);
  const result = await bench.result(answer);
  expect(JSON.parse(result)).toMatchObject({ ok: false, code: "DECLINED" });
  expect(result).not.toContain("ghp_pasted-here");
  await expect(bench.stored()).resolves.toBeNull();
});
