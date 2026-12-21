// The join tests named in `.agents/skills/matter-build/SKILL.md` (Tests) beside the
// quit's (`main-runtime.test.ts`): main's real graph on Node (`owners`), the
// tests' fixture quark in a real process, and the window's requests through
// main's real door, as a connection of the window's.
// Each waits on events alone: an answer, a state's change, a line written.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, test } from "vitest";
import { Connections } from "../src/door/connections.ts";
import type { Answer } from "../src/door/dispatch.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { Agent } from "../src/server/agent.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { fixture } from "./fixture.ts";
import { owners, written } from "./main-owners.ts";
import { tempFolder } from "./temp-folder.ts";
import { heardOn, testSides } from "./test-connection.ts";

type Owners = Parameters<typeof owners>[1];

/** Main's owners and its window's door over `home`, with Matter's window
 * open: `ask` sends what its page would, on its connection, which hears
 * what main pushes in `page.heard`, until `page.reloads` ends it and opens
 * the next document's. `cancelled` cancels an `ask` as its frame's cancel
 * does: its handler is interrupted, and it answers what a stopped call does. */
async function matter(home: string, options: Owners = {}) {
  const { server } = await owners(home, options);
  const runtime = ManagedRuntime.make(server);
  await runtime.context();
  const opened = () => {
    const scope = Effect.runSync(Scope.make());
    const { sides, heard } = testSides();
    const connection = runtime.runSync(
      Connections.use((connections) => connections.open("window", sides)).pipe(
        Scope.provide(scope),
      ),
    );
    return { scope, connection, heard };
  };
  let document = opened();
  const page = {
    heard: () => document.heard,
    reloads: async () => {
      const last = document;
      document = opened();
      await Effect.runPromise(Scope.close(last.scope, Exit.void));
    },
  };
  const read = (answer: Answer) => (answer.ok ? answer.value : answer.failure);
  const asked = (channel: string, args: unknown[]) =>
    runtime.runFork(
      WindowDoor.use(({ door }) => door.dispatch(document.connection, channel, args)),
    );
  const ask = (channel: string, ...args: unknown[]): Promise<unknown> =>
    runtime.runPromise(Fiber.join(asked(channel, args))).then(read);
  const cancelled = (channel: string, ...args: unknown[]) => {
    const fiber = asked(channel, args);
    return () =>
      runtime.runPromise(
        Effect.andThen(
          Fiber.interrupt(fiber),
          WindowDoor.use(({ door }) => Effect.succeed(read(door.stopped(channel)))),
        ),
      );
  };
  return { runtime, ask, cancelled, page };
}

/** A client connected beside Matter's window, as a paired page will be,
 * hearing what is pushed to it, until `end`. */
const client = (runtime: ManagedRuntime.ManagedRuntime<Connections, unknown>) => {
  const scope = Effect.runSync(Scope.make());
  const { sides, heard } = testSides();
  runtime.runSync(
    Connections.use((connections) => connections.open({ device: "a-device" }, sides)).pipe(
      Scope.provide(scope),
    ),
  );
  return { heard, end: () => runtime.runPromise(Scope.close(scope, Exit.void)) };
};

/** The cards a connection was last told of. */
const lastCards = (heard: readonly unknown[][]) =>
  heardOn(heard, "matter.confirmations.subscribe").at(-1)?.[0];

/** The quarks once every one is ready. */
const ready = (runtime: ManagedRuntime.ManagedRuntime<QuarkStates, unknown>) =>
  runtime
    .runPromise(
      QuarkStates.use((states) =>
        SubscriptionRef.changes(states.state).pipe(
          Stream.filter((state) => state.quarks.every((quark) => quark.status === "ready")),
          Stream.runHead,
        ),
      ),
    )
    .then((state) => Option.getOrThrow(state).quarks as readonly QuarkDescriptor[]);

/** A window's call of the fixture's workspace member, as the page makes it. */
const call = <A>(
  ask: (channel: string, ...args: unknown[]) => A,
  quark: QuarkDescriptor,
  member: string,
  input: unknown,
) =>
  ask("matter.call", quark.manifest.id, {
    run: quark.run,
    service: `${quark.manifest.id}.workspace`,
    member,
    input,
  });

const ledger = async (home: string) =>
  JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as unknown[];

test("quitting, Matter's endpoint answers MATTER_QUITTING from its routes' end until its listener closes", async () => {
  const root = await tempFolder("join-quitting");
  const home = await tempFolder("join-quitting-home");
  const told = join(root, "agent.jsonl");
  const release = join(root, "quit-done");
  process.env.FAKE_AGENT_LOG = told;
  process.env.FAKE_AGENT_QUIT_HOLD = release;
  try {
    const { layer } = await owners(home, { agent: resolve("tests/fixtures/fake-agent.mjs") });
    const runtime = ManagedRuntime.make(layer);
    await runtime.context();
    await runtime.runPromise(Agent.use((agent) => agent.request({ type: "open" })));
    const { url, agentToken } = await runtime.runPromise(
      EndpointAccess.use((access) => access.address),
    );
    const quitting = runtime.dispose();
    // Matter's agent is asked to quit after the endpoint's routes have closed
    // and before its listener does; it holds its answer while the test asks.
    await written(told, JSON.stringify({ type: "quit" }));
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
        params: { name: "matter_windows", arguments: {} },
      }),
    });
    const { result } = (await response.json()) as { result: { content: { text: string }[] } };
    expect(JSON.parse(result.content[0]?.text ?? "null")).toMatchObject({
      ok: false,
      code: "MATTER_QUITTING",
    });
    await writeFile(release, "");
    await quitting;
    expect(await ledger(home)).toEqual([]);
  } finally {
    delete process.env.FAKE_AGENT_LOG;
    delete process.env.FAKE_AGENT_QUIT_HOLD;
  }
});

test("a permission switched from the page reaches the quark's gate, and only for the package its row showed", async () => {
  const root = await tempFolder("join-permission");
  const { home } = await fixture(root, {
    id: "acts",
    thisRuntime: true,
    permission: "act",
    gated: { member: "increment" },
  });
  const { runtime, ask } = await matter(home);
  const [quark] = await ready(runtime);
  if (!quark) throw new Error("The fixture runs");
  const permissions = async () =>
    JSON.parse(await readFile(join(home, "permissions.json"), "utf8").catch(() => "{}"))
      .installations?.[quark.installation] ?? {};
  // Off, as every allowed action starts: the call is refused before it runs.
  expect(await call(ask, quark, "increment", { amount: 1 })).toMatchObject({ ok: false });
  expect(
    await ask("matter.setPermission", quark.installation, quark.revision, "act", true),
  ).toBeUndefined();
  expect(await permissions()).toEqual({ act: true });
  expect(await call(ask, quark, "increment", { amount: 1 })).toMatchObject({ ok: true });
  // A row shown for another package switches nothing.
  expect(
    await ask("matter.setPermission", quark.installation, "another-revision", "act", false),
  ).toMatchObject({ code: "QUARK_CHANGED" });
  expect(await permissions()).toEqual({ act: true });
  expect(await call(ask, quark, "increment", { amount: 1 })).toMatchObject({ ok: true });
  await runtime.dispose();
  expect(await ledger(home)).toEqual([]);
});

test("a quark's card is every connection's, outlives them, is answered once, and goes with the call that asked", async () => {
  const root = await tempFolder("join-card");
  const { home } = await fixture(root, { id: "asks", thisRuntime: true });
  const { runtime, ask, cancelled, page } = await matter(home);
  const [quark] = await ready(runtime);
  if (!quark) throw new Error("The fixture runs");
  /** The cards waiting, once there are `count`. */
  const cards = (count: number) =>
    runtime.runPromise(
      Confirmations.use((confirmations) =>
        confirmations.changes.pipe(
          Stream.filter((waiting) => waiting.length === count),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        ),
      ),
    );
  const card = { title: "Ship it?", rows: [], confirmLabel: "Ship" };
  // Asked within the window's call, answered by the person on Matter's page.
  const shipping = call(ask, quark, "confirm", card);
  const [asked] = await cards(1);
  expect(asked?.requester.installation).toBe(quark.installation);
  expect(
    await ask("matter.confirmations.resolve", { id: asked?.id, decision: "confirmed" }),
  ).toEqual({ ok: true });
  expect(await shipping).toMatchObject({ ok: true, value: { decision: "confirmed" } });
  await cards(0);
  // Asked by what no connection owns, as an agent's call, it shows in every
  // connection, and outlives them all.
  const beside = client(runtime);
  const waiting = runtime.runPromise(
    Confirmations.use((confirmations) =>
      confirmations.ask(card, {
        id: quark.manifest.id,
        installation: quark.installation,
        title: "Asks",
      }),
    ),
  );
  const [put] = await cards(1);
  expect(lastCards(beside.heard)).toMatchObject([{ id: put?.id }]);
  const windowCards = () => lastCards(page.heard());
  expect(windowCards()).toMatchObject([{ id: put?.id }]);
  await page.reloads();
  await beside.end();
  expect(await runtime.runPromise(Confirmations.use((each) => each.snapshot))).toMatchObject([
    { id: put?.id },
  ]);
  // A client that arrives answers it, as its handler does: every list drops
  // it, and the window's late answer is refused, as a stale one is.
  const arrived = client(runtime);
  expect(
    await runtime.runPromise(
      ConfirmationAnswers.use((answers) =>
        answers.resolve({ id: put?.id ?? "", decision: "confirmed" }),
      ),
    ),
  ).toBe(true);
  expect(await waiting).toEqual({ decision: "confirmed" });
  await cards(0);
  expect(lastCards(arrived.heard)).toEqual([]);
  expect(windowCards()).toEqual([]);
  expect(await ask("matter.confirmations.resolve", { id: put?.id, decision: "cancelled" })).toEqual(
    { ok: false },
  );
  // A call that stops takes its card with it, and nothing answers it after.
  const dropped = call(cancelled, quark, "confirm", card);
  const [left] = await cards(1);
  expect(await dropped()).toEqual({
    ok: false,
    error: {
      code: "ABORTED",
      message: "The call was stopped.",
      guidance: "Check its outcome before retrying.",
      detail: { mayHaveRun: true },
    },
  });
  await cards(0);
  expect(
    await ask("matter.confirmations.resolve", { id: left?.id, decision: "confirmed" }),
  ).toEqual({ ok: false });
  await runtime.dispose();
  expect(await ledger(home)).toEqual([]);
});

test("a secret row's value goes from the person's card to the quark alone, never to its page", async () => {
  const root = await tempFolder("join-secret-row");
  const { home } = await fixture(root, { id: "keyed", thisRuntime: true, secretRow: true });
  const { runtime, ask, page } = await matter(home);
  const [quark] = await ready(runtime);
  if (!quark) throw new Error("The fixture runs");
  // The row the quark's Settings tab draws: a button to Matter's card.
  expect(quark.manifest.settingRows).toEqual([
    { key: "token", kind: "secret", title: "Token", help: "The fixture's token.", secret: "token" },
  ]);
  const cards = (count: number) =>
    runtime.runPromise(
      Confirmations.use((confirmations) =>
        confirmations.changes.pipe(
          Stream.filter((waiting) => waiting.length === count),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        ),
      ),
    );
  // Its Set button, as the page presses it, for the package the row showed.
  const identity = {
    id: quark.manifest.id,
    installation: quark.installation,
    revision: quark.revision,
  };
  const setting = ask("matter.requestSettingSecret", identity, "token");
  const [card] = await cards(1);
  expect(card).toMatchObject({ title: "Set token", input: { secret: true } });
  expect(
    await ask("matter.confirmations.resolve", {
      id: card?.id,
      decision: "confirmed",
      inputValue: "kept-in-matter",
    }),
  ).toEqual({ ok: true });
  expect(await setting).toEqual({ ok: true, set: "token" });
  // Even an optional secret shows as saved without ever sharing the value.
  expect((await ready(runtime))[0]?.savedSecretRows).toEqual(["token"]);
  // The quark reads it, and heard it change; the page never had it.
  expect(await call(ask, quark, "getSecret", { key: "token" })).toMatchObject({
    ok: true,
    value: "kept-in-matter",
  });
  expect(await call(ask, quark, "heardSecrets", undefined)).toMatchObject({
    ok: true,
    value: ["token"],
  });
  expect(JSON.stringify(page.heard())).not.toContain("kept-in-matter");
  // A row shown for another package sets nothing.
  expect(
    await ask("matter.requestSettingSecret", { ...identity, revision: "another" }, "token"),
  ).toMatchObject({ code: "QUARK_CHANGED" });
  await runtime.dispose();
  expect(await ledger(home)).toEqual([]);
});

test("a removed quark's stores go only once its process has ended", async () => {
  const root = await tempFolder("join-removal");
  const journal = join(root, "journal.txt");
  const release = join(root, "cleaned");
  const { home } = await fixture(root, {
    id: "gone",
    marker: "gone",
    thisRuntime: true,
    journal: true,
    journalAt: journal,
    permission: "act",
    cleanupWaitsFor: release,
  });
  const { runtime, ask } = await matter(home);
  const [quark] = await ready(runtime);
  if (!quark) throw new Error("The fixture runs");
  const data = quarkDataDir(home, "gone");
  await runtime.runPromise(
    QuarkSecrets.use((secrets) => secrets.set(quark.installation, "token", "kept")),
  );
  expect(
    await ask("matter.setPermission", quark.installation, quark.revision, "act", true),
  ).toBeUndefined();
  expect(existsSync(data)).toBe(true);
  const removing = ask(
    "matter.quarks.remove",
    { id: quark.manifest.id, installation: quark.installation, revision: quark.revision },
    { data: "delete" },
  );
  // Its process is stopping and holds its cleanup: nothing of it is collected yet.
  await written(journal, "stop gone");
  expect(existsSync(data)).toBe(true);
  expect(
    await runtime.runPromise(
      QuarkSecrets.use((secrets) => secrets.get(quark.installation, "token")),
    ),
  ).toBe("kept");
  await writeFile(release, "");
  expect(await removing).toMatchObject({ ok: true });
  // Once it has ended, its data, its secret and its allowed actions go.
  expect(existsSync(data)).toBe(false);
  expect(existsSync(join(home, "secrets", quark.installation))).toBe(false);
  const switches = JSON.parse(await readFile(join(home, "permissions.json"), "utf8"));
  expect(switches.installations?.[quark.installation]).toBeUndefined();
  await runtime.dispose();
  expect(await ledger(home)).toEqual([]);
});

test("a removed quark whose cleanup throws is gone from published state once its process exits, keeping its data and logging the cleanup error", async () => {
  const root = await tempFolder("join-removal-cleanup-fails");
  const { home } = await fixture(root, {
    id: "messy",
    cleanupFails: true,
    thisRuntime: true,
    journal: true,
  });
  const { runtime, ask } = await matter(home);
  const [quark] = await ready(runtime);
  if (!quark) throw new Error("The fixture runs");
  const data = quarkDataDir(home, "messy");
  expect(existsSync(join(data, "journal.txt"))).toBe(true);

  const removed = await ask(
    "matter.quarks.remove",
    { id: quark.manifest.id, installation: quark.installation, revision: quark.revision },
    { data: "keep" },
  );
  expect(removed).toMatchObject({ ok: true, quarks: { installed: [] } });

  const published = await runtime.runPromise(
    QuarkStates.use((states) => SubscriptionRef.get(states.state)),
  );
  expect(published.quarks).toEqual([]);
  expect(JSON.parse(await readFile(join(home, "installed.json"), "utf8"))).toEqual({});
  expect(await ledger(home)).toEqual([]);
  expect(existsSync(join(data, "journal.txt"))).toBe(true);
  await expect
    .poll(() => readFile(join(home, "logs", "messy.log"), "utf8").catch(() => ""))
    .toContain("cleanup refused");
  await runtime.dispose();
  expect(await ledger(home)).toEqual([]);
});
