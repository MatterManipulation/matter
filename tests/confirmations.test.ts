import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { expect, expectTypeOf, test } from "vitest";
import { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { STRICT } from "../src/home/file.ts";
import { processRecords } from "../src/home/processes.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { outcomeOfAnswer, requestedBy, takesNote } from "../src/sdk/confirmations.ts";
import {
  confirmationInputSchema,
  confirmationOutcomeSchema,
  confirmationResolutionSchema,
} from "../src/sdk/confirmations-schema.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WebDesk } from "../src/server/desks.ts";
import { registerPageIpc } from "../src/server/page-handlers.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { fixture } from "./fixture.ts";
import type { Supervisor } from "./host-fixture.ts";
import { launch, testHost, testSupervisor } from "./host-fixture.ts";
import { callNow, callNowOn } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

const board = { id: "board", installation: "board", title: "Board" };
const PROJECTS_MAIN = {
  kind: "quark-agent",
  quark: "Projects",
  name: "Main",
  conversation: { kind: "quark", installation: "projects", key: "main", record: "a".repeat(32) },
} as const;
const keys = { id: "keys", installation: "keys", title: "Keys" };

test("human input stays on the confirmation channel, stale decisions cannot approve a replacement", async () => {
  const queue = confirmationQueue();
  const controller = new AbortController();
  const input = {
    title: "Unlock a key?",
    rows: [],
    confirmLabel: "Assume",
    input: { label: "MFA", pattern: "^\\d{6}$" },
  };
  const first = queue.request(input, keys, controller.signal).outcome;
  const id = queue.snapshot()[0]?.id ?? "";
  expect(queue.resolve({ id, decision: "confirmed", inputValue: "wrong" })).toBe(false);
  expect(
    queue.resolve({ id, decision: "cancelled", note: "  After lunch  ", inputValue: "123456" }),
  ).toBe(true);
  expect(await first).toEqual({ decision: "cancelled", note: "After lunch" });
  const second = queue.request(input, keys, controller.signal).outcome;
  expect(queue.resolve({ id, decision: "confirmed", inputValue: "123456" })).toBe(false);
  expect(
    queue.resolve({
      id: queue.snapshot()[0]?.id ?? "",
      decision: "confirmed",
      inputValue: "654321",
    }),
  ).toBe(true);
  expect(await second).toEqual({ decision: "confirmed", inputValue: "654321" });
  const cancelled = queue.request(input, keys, controller.signal).outcome;
  controller.abort();
  expect(await cancelled).toEqual({ decision: "timeout" });
  expect(queue.snapshot()).toEqual([]);
});

test("a request from a call that already ended never reaches the person", async () => {
  const queue = confirmationQueue();
  const ended = new AbortController();
  ended.abort();
  const asked = queue.request(
    { title: "Deploy?", rows: [], confirmLabel: "Go" },
    board,
    ended.signal,
  );
  expect(asked.waiting).toBe(false);
  expect(queue.snapshot()).toEqual([]);
  expect(await asked.outcome).toEqual({ decision: "timeout" });
});

test("a waiting request is what was asked: changing what was passed in, or the rows read back, changes neither the card nor what answers it", () => {
  const queue = confirmationQueue();
  const asking = () => ({
    title: "Unlock a key?",
    rows: [{ label: "Role", value: "admin" }],
    confirmLabel: "Assume",
    input: { label: "MFA", pattern: "^\\d{6}$" },
  });
  const input = asking();
  const requester = { ...keys };
  queue.request(input, requester, new AbortController().signal);
  const waiting = [{ ...asking(), requester: keys }];
  expect(queue.snapshot()).toMatchObject(waiting);
  // Whoever asked changes what it passed in.
  input.rows.push({ label: "Account", value: "prod" });
  input.input.pattern = ".*";
  requester.installation = "notes";
  expect(queue.snapshot()).toMatchObject(waiting);
  // Whoever reads the queue adds to the rows it was given.
  queue.snapshot()[0]?.rows.push({ label: "Account", value: "prod" });
  expect(queue.snapshot()).toMatchObject(waiting);
  // Still answered by its pattern, and still its installation's.
  const id = queue.snapshot()[0]?.id ?? "";
  expect(queue.resolve({ id, decision: "confirmed", inputValue: "wrong" })).toBe(false);
  queue.cancelInstallation("notes");
  expect(queue.snapshot()).toMatchObject(waiting);
});

test("requests wait their turn, oldest first, until one requester or all of them have too many", async () => {
  const queue = confirmationQueue();
  const signal = new AbortController().signal;
  const ask = (title: string, requester = board) =>
    queue.request({ title, rows: [], confirmLabel: "Go" }, requester, signal).outcome;
  const deploy = ask("Deploy?");
  const role = ask("Unlock a key?", keys);
  expect(queue.snapshot().map(({ title, requester }) => [title, requester.title])).toEqual([
    ["Deploy?", "Board"],
    ["Unlock a key?", "Keys"],
  ]);
  for (let index = 2; index <= 8; index += 1) void ask(`Deploy ${index}?`);
  expect(await ask("A ninth?")).toEqual({ decision: "busy" });
  // Refused at once, it never waited for the person.
  expect(
    queue.request({ title: "A tenth?", rows: [], confirmLabel: "Go" }, board, signal).waiting,
  ).toBe(false);
  // Keys still has room, until everyone together has 32.
  for (let index = 2; index <= 8; index += 1) void ask(`Key ${index}?`, keys);
  for (const other of ["a", "b"])
    for (let index = 1; index <= 8; index += 1)
      void ask(`${other} ${index}?`, { id: other, installation: other, title: other });
  expect(queue.snapshot()).toHaveLength(32);
  expect(await ask("One more?", { id: "c", installation: "c", title: "C" })).toEqual({
    decision: "busy",
  });

  // Answering one leaves the rest waiting, in order.
  const first = queue.snapshot()[0];
  queue.resolve({ id: first?.id ?? "", decision: "confirmed" });
  expect(await deploy).toEqual({ decision: "confirmed" });
  expect(queue.snapshot()[0]?.title).toBe("Unlock a key?");
  void role;
});

/** Main's cards, for `body`. */
const onCards = <A, E>(
  body: () => Effect.Effect<A, E, Confirmations | ConfirmationAnswers | Connections>,
) => body().pipe(Effect.provide(Layer.mergeAll(Confirmations.layer, Connections.layer)));
const deploy = { title: "Deploy?", rows: [], confirmLabel: "Deploy" };

it.effect(
  "main keeps the first notification on its consent request, separate from confirmation input",
  () =>
    onCards(() =>
      Effect.gen(function* () {
        const confirmations = yield* Confirmations;
        const notification = { title: "Review ready", body: "Two local files changed." };
        const asked = yield* Effect.forkScoped(
          confirmations.ask(deploy, board, undefined, undefined, notification),
          { startImmediately: true },
        );
        notification.title = "Changed by the caller";
        const [card] = yield* confirmations.snapshot;
        expect(card?.notification).toEqual({
          title: "Review ready",
          body: "Two local files changed.",
        });
        const answers = yield* ConfirmationAnswers;
        expect(yield* answers.resolve({ id: card?.id ?? "", decision: "cancelled" })).toBe(true);
        expect(yield* Fiber.join(asked)).toEqual({ decision: "cancelled" });
      }).pipe(Effect.scoped),
    ),
);

it.effect(
  "a request waits for the person however long they take, and ends when what asked stops",
  () =>
    onCards(() =>
      Effect.gen(function* () {
        const confirmations = yield* Confirmations;
        const asked = yield* Effect.forkChild(confirmations.ask(deploy, board));
        yield* TestClock.adjust("31 minutes");
        expect(asked.pollUnsafe()).toBeUndefined();
        expect(yield* confirmations.snapshot).toHaveLength(1);
        yield* Fiber.interrupt(asked);
        expect(yield* confirmations.snapshot).toEqual([]);
      }),
    ),
);

it.effect(
  "a card whose asker stopped leaves the queue, and a late answer to it resolves nothing",
  () =>
    onCards(() =>
      Effect.gen(function* () {
        const confirmations = yield* Confirmations;
        const answers = yield* ConfirmationAnswers;
        const asked = yield* Effect.forkChild(confirmations.ask(deploy, board));
        yield* Effect.yieldNow;
        const [card] = yield* confirmations.snapshot;
        yield* Fiber.interrupt(asked);
        expect(yield* confirmations.snapshot).toEqual([]);
        expect(yield* answers.resolve({ id: card?.id ?? "", decision: "confirmed" })).toBe(false);
      }),
    ),
);

it.effect(
  "a card is the server's: asked while no connection is there it waits, and a connection that arrives reads it",
  () =>
    onCards(() =>
      Effect.gen(function* () {
        const confirmations = yield* Confirmations;
        const asked = yield* Effect.forkChild(confirmations.ask(deploy, board));
        yield* TestClock.adjust("1 hour");
        expect(asked.pollUnsafe()).toBeUndefined();
        // Only the cards are read, which need nothing but them.
        const door = makeDoor<Confirmations>(() => {});
        yield* Effect.provideService(
          registerPageIpc(door.answer as never),
          WebDesk,
          {} as WebDesk["Service"],
        );
        const arrived = yield* (yield* Connections).open({ device: "a-device" }, testSides().sides);
        const read = yield* door.dispatch(arrived, "matter.confirmations.snapshot", []);
        expect(read).toMatchObject({ ok: true, value: [{ title: "Deploy?" }] });
        yield* Fiber.interrupt(asked);
      }).pipe(Effect.scoped),
    ),
);

test("asking is all Confirmations offers: answering is ConfirmationAnswers' alone", () => {
  type Asks = keyof Confirmations["Service"];
  expectTypeOf<Asks>().toEqualTypeOf<
    "ask" | "snapshot" | "changes" | "closeInstallation" | "closeComputer"
  >();
  expectTypeOf<keyof ConfirmationAnswers["Service"]>().toEqualTypeOf<"resolve">();
});

test("a request names the agent that wants it", () => {
  const queue = confirmationQueue();
  queue.request(
    { title: "Deploy?", rows: [], confirmLabel: "Deploy" },
    board,
    new AbortController().signal,
    PROJECTS_MAIN,
  );
  queue.request(
    { title: "Export?", rows: [], confirmLabel: "Export" },
    board,
    new AbortController().signal,
  );
  const [named, plain] = queue.snapshot();
  expect(named?.caller).toEqual(PROJECTS_MAIN);
  expect(plain?.caller).toBeUndefined();
  // Its card names the agent by its quark, and by its own name only when that says more.
  expect(requestedBy({ requester: board, caller: PROJECTS_MAIN })).toBe(
    "Board, for Projects · Main",
  );
  expect(requestedBy({ requester: board, caller: { ...PROJECTS_MAIN, name: "Projects" } })).toBe(
    "Board, for Projects",
  );
  const matter = { id: ":matter" as const, title: "Matter" };
  expect(requestedBy({ requester: matter, caller: { kind: "matter-agent" } })).toBe(
    "Matter's agent",
  );
  expect(requestedBy({ requester: matter, caller: PROJECTS_MAIN })).toBe(
    "Matter, for Projects · Main",
  );
});

test("a request is for whoever is behind the call it was asked during: the person's window, an agent, or nobody once it ended", async () => {
  const root = await tempFolder("confirmation");
  const queue = confirmationQueue();
  // Its one tool asks the person, as a deploy does.
  const { installed, home } = await fixture(root, { operationMember: "deploy" });
  const host = testHost(installed, home, {
    confirmations: (_quark, input, signal, caller) => queue.request(input, board, signal, caller),
  });
  try {
    await host.start();
    const asking = (member: string, title: string) =>
      callNow(host, "fixture", {
        service: "fixture.workspace",
        member,
        input: { title, rows: [], confirmLabel: "Open" },
      });
    void asking("confirm", "Open connection?").catch(() => {});
    void host
      .runTool("fixture", "matter_fixture_get", {}, undefined, undefined, MATTER_AGENT)
      .catch(() => {});
    await asking("confirmLater", "Close connection?");
    await writeFile(join(quarkDataDir(home, "fixture"), "release-later"), "");
    await expect(
      callNow(host, "fixture", {
        service: "fixture.workspace",
        member: "lateConfirmation",
        input: {},
      }),
    ).resolves.toEqual({ ok: true, value: { decision: "timeout" } });
    await expect.poll(() => queue.snapshot()).toHaveLength(2);
    expect(
      Object.fromEntries(queue.snapshot().map(({ title, caller }) => [title, caller])),
    ).toEqual({
      "Open connection?": { kind: "person" },
      "Deploy web-app?": { kind: "matter-agent" },
    });
  } finally {
    await host.dispose();
  }
});

test("a cancelled request retires its confirmation and ignores a late native approval", async () => {
  const queue = confirmationQueue();
  try {
    const controller = new AbortController();
    const result = queue.request(
      { title: "Run?", rows: [], confirmLabel: "Run" },
      { id: "fixture", installation: "first", title: "Fixture" },
      controller.signal,
    ).outcome;
    const [card] = queue.snapshot();
    expect(queue.snapshot()).toHaveLength(1);
    controller.abort();
    expect(await result).toEqual({ decision: "timeout" });
    expect(queue.snapshot()).toEqual([]);
    expect(queue.resolve({ id: card?.id ?? "", decision: "confirmed" })).toBe(false);
    expect(queue.snapshot()).toEqual([]);
  } finally {
    await queue.dispose();
  }
});

test("an installed quark waits for the native human decision and loses it when its call is cancelled", async () => {
  const root = await tempFolder("confirmation");
  const manager = confirmationQueue();
  let supervisor: Supervisor | undefined;
  try {
    const installed = await fixture(root);
    supervisor = testSupervisor(installed.installed, {
      launch,
      home: installed.home,
      processes: processRecords(installed.home),
      confirmations: (_quark, input, signal) => manager.request(input, board, signal),
    });
    supervisor.start();
    await expect.poll(() => supervisor?.state.hostStatus).toBe("ready");
    const call = {
      service: "fixture.workspace",
      member: "confirm",
      input: { title: "Open connection?", rows: [], confirmLabel: "Open" },
    };
    const pending = callNowOn(supervisor, "fixture", "confirm-one", call);
    await expect.poll(() => manager.snapshot()).toHaveLength(1);
    // A second of the same quark's waits beside it, asked by its requester.
    const another = callNowOn(supervisor, "fixture", "confirm-another", {
      ...call,
      input: { title: "Close connection?", rows: [], confirmLabel: "Close" },
    });
    await expect.poll(() => manager.snapshot()).toHaveLength(2);
    expect(manager.snapshot().map(({ title }) => title)).toEqual([
      "Open connection?",
      "Close connection?",
    ]);
    manager.resolve({ id: manager.snapshot()[1]?.id ?? "", decision: "confirmed" });
    expect(await another).toEqual({ decision: "confirmed" });
    manager.resolve({
      id: manager.snapshot()[0]?.id ?? "",
      decision: "cancelled",
      note: "Use staging",
    });
    expect(await pending).toEqual({ decision: "cancelled", note: "Use staging" });
    const cancelled = callNowOn(supervisor, "fixture", "confirm-two", call);
    const rejected = expect(cancelled).rejects.toThrow();
    await expect.poll(() => manager.snapshot()).toHaveLength(1);
    const stale = manager.snapshot()[0]?.id ?? "";
    supervisor.cancel("confirm-two");
    await rejected;
    await expect.poll(() => manager.snapshot()).toEqual([]);
    expect(manager.resolve({ id: stale, decision: "confirmed" })).toBe(false);
  } finally {
    await supervisor?.close();
  }
});

test("a confirmation ends with its call, though the quark's handler ignores that it was stopped", async () => {
  const root = await tempFolder("confirmation");
  const manager = confirmationQueue();
  let supervisor: Supervisor | undefined;
  try {
    const installed = await fixture(root);
    supervisor = testSupervisor(installed.installed, {
      launch,
      home: installed.home,
      processes: processRecords(installed.home),
      confirmations: (_quark, input, signal) => manager.request(input, board, signal),
    });
    supervisor.start();
    await expect.poll(() => supervisor?.state.hostStatus).toBe("ready");
    const ignoring = callNowOn(supervisor, "fixture", "ignores-signal", {
      service: "fixture.workspace",
      member: "confirmIgnoringSignal",
      input: { title: "Open connection?", rows: [], confirmLabel: "Open" },
    });
    const rejected = expect(ignoring).rejects.toThrow();
    await expect.poll(() => manager.snapshot()).toHaveLength(1);
    supervisor.cancel("ignores-signal");
    await rejected;
    await expect.poll(() => manager.snapshot()).toEqual([]);
  } finally {
    await supervisor?.close();
  }
});

test("a card's details may leave out their heading and an item its title, but never give one empty", () => {
  const decode = Schema.decodeUnknownResult(confirmationInputSchema, { onExcessProperty: "error" });
  const card = (details: unknown) => ({
    title: "Connect GitHub",
    rows: [],
    confirmLabel: "Save",
    details,
  });
  const steps = { items: [{ body: "Create a classic token with repo." }] };
  expect(Result.isSuccess(decode(card(steps)))).toBe(true);
  expect(Result.isFailure(decode(card({ ...steps, label: "" })))).toBe(true);
  expect(Result.isFailure(decode(card({ items: [{ title: "", body: "x" }] })))).toBe(true);
});

test("a note goes only to an agent, and never with a secret, whoever asks", () => {
  const secret = Schema.decodeUnknownSync(confirmationInputSchema, { onExcessProperty: "error" })({
    title: "Set GitHub token",
    rows: [],
    input: { label: "GitHub token", secret: true },
    confirmLabel: "Save",
  });
  const plain = Schema.decodeUnknownSync(confirmationInputSchema, { onExcessProperty: "error" })({
    ...secret,
    input: { label: "Code" },
  });
  const agent = { kind: "matter-agent" } as const;
  expect(takesNote({ ...plain, caller: agent })).toBe(true);
  expect(takesNote({ ...plain, caller: { kind: "person" } })).toBe(false);
  expect(takesNote({ ...secret, caller: agent })).toBe(false);
  // The card offers none on a secret, and a decline that carries one anyway is refused.
  expect(outcomeOfAnswer(secret, { decision: "cancelled" })).toEqual({ decision: "cancelled" });
  expect(outcomeOfAnswer(secret, { decision: "cancelled", note: "ghp_123" })).toBeUndefined();
  expect(outcomeOfAnswer(plain, { decision: "cancelled", note: "Not now" })).toEqual({
    decision: "cancelled",
    note: "Not now",
  });
});

test("an answer with anything Matter's dialog doesn't send is refused, naming no value", () => {
  const answer = { id: "c1", decision: "confirmed", inputValue: "hunter2" };
  expect(Schema.decodeUnknownSync(confirmationResolutionSchema)(answer, STRICT)).toEqual(answer);
  const surprise = Schema.decodeUnknownResult(confirmationResolutionSchema)(
    { ...answer, extra: true },
    STRICT,
  );
  expect(surprise._tag === "Success").toBe(false);
  expect(JSON.stringify(surprise._tag === "Failure" ? surprise.failure : undefined)).not.toContain(
    "hunter2",
  );
});

test("a method or tool under a permission is refused while it's off, whoever calls: the quark's own window too", async () => {
  const root = await tempFolder("gated");
  const manager = confirmationQueue();
  let supervisor: Supervisor | undefined;
  try {
    const installed = await fixture(root, { permission: "act", gated: { member: "increment" } });
    supervisor = testSupervisor(installed.installed, {
      launch,
      home: installed.home,
      processes: processRecords(installed.home),
      confirmations: (_quark, input, signal, caller) =>
        manager.request(input, board, signal, caller),
    });
    supervisor.start();
    await expect.poll(() => supervisor?.state.hostStatus).toBe("ready");
    const increment = (id: string) =>
      supervisor &&
      callNowOn(supervisor, "fixture", id, {
        service: "fixture.workspace",
        member: "increment",
        input: { amount: 1 },
      });
    // Its agent tool too, called by the window on the service the tool is served on.
    const tool = (id: string) =>
      supervisor &&
      callNowOn(supervisor, "fixture", id, {
        service: "fixture.agent",
        member: "getState",
        input: {},
      });
    await expect(increment("off")).rejects.toMatchObject({ code: "PERMISSION_OFF" });
    await expect(tool("tool off")).rejects.toMatchObject({ code: "PERMISSION_OFF" });
    supervisor.setPermissions({
      installations: { [installed.installed[0]?.installation ?? "missing"]: { act: true } },
      seeWindows: true,
    });
    await expect(increment("on")).resolves.toBe(1);
    await expect(tool("tool on")).resolves.toHaveProperty("value");
    // It acts at once: nothing was put to the person.
    expect(manager.snapshot()).toEqual([]);
  } finally {
    await supervisor?.close();
  }
});

test("only a request that offers a second way to confirm is confirmed with it", () => {
  const offered = { alternative: { label: "Always allow" } };
  expect(outcomeOfAnswer(offered, { decision: "confirmed", alternative: true })).toEqual({
    decision: "confirmed",
    alternative: true,
  });
  expect(outcomeOfAnswer({}, { decision: "confirmed", alternative: true })).toBeUndefined();
  expect(outcomeOfAnswer(offered, { decision: "cancelled", alternative: true })).toBeUndefined();
  expect(outcomeOfAnswer(offered, { decision: "confirmed" })).toEqual({ decision: "confirmed" });
});

test("confirmations count code points, keep secret whitespace and reject nested extras", () => {
  const decode = Schema.decodeUnknownSync(confirmationInputSchema, STRICT);
  const input = {
    title: "🌍".repeat(300),
    confirmLabel: "Allow",
    rows: [{ label: "Target", value: "one" }],
    input: { label: "Password", secret: true },
  };
  expect(decode(input).title).toBe(input.title);
  for (const value of [
    { ...input, title: "🌍".repeat(301) },
    { ...input, rows: [{ label: "Target", value: "one", extra: true }] },
    { ...input, input: { ...input.input, extra: true } },
  ])
    expect(() => decode(value)).toThrow();
  const outcome = {
    decision: "confirmed",
    alternative: true,
    note: "🌍".repeat(500),
    inputValue: " secret ",
  };
  const answered = Schema.decodeUnknownSync(confirmationOutcomeSchema, STRICT);
  expect(answered(outcome).inputValue).toBe(" secret ");
  for (const value of [
    { ...outcome, extra: true },
    { ...outcome, note: "🌍".repeat(501) },
  ])
    expect(() => answered(value)).toThrow();
});
