import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { expect, test } from "vitest";
import { IPC, leafAt, type RequestPath, shape } from "../src/contract/channels.ts";
import { Connection, type Opened } from "../src/door/connection.ts";
import { type Answer, makeDoor } from "../src/door/dispatch.ts";
import { ATTACHMENT_MAX_BYTES } from "../src/sdk/attachments.ts";
import { matterFailure, matterFailureOf } from "../src/sdk/coded-error.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { isIpcFailure } from "../src/sdk/ipc-failure.ts";
import { connectorIcons } from "../src/server/connector-icons.ts";
import { doorCalls } from "./door-calls.ts";
import { testSides } from "./test-connection.ts";

class Changed extends matterFailure<Changed>()("QUARK_CHANGED", {
  fields: { report: Schema.optional(Schema.String) },
  message: "It changed meanwhile",
  guidance: "Look again",
  agentGuidance: "Read installed.json again",
}) {}

/** A service only the runtime's layer provides: a handler that reads it ran in that runtime. */
class Launcher extends Context.Service<Launcher, { readonly path: string }>()(
  "@matter/test/Launcher",
) {}
/** Arguments that don't fit the table: refused coded, before any handler. */
const REFUSED = expect.objectContaining({ code: "INVALID_INPUT" });

const layer = Layer.succeed(Launcher, { path: "/home/bin/matter-quark" });
const runtime = ManagedRuntime.make(layer);

/** The door on `runtime`'s services, as Matter's window calls it, in a
 * scope whose end is Matter quitting (`quit`), with what it wrote to
 * Matter's log. */
function answering() {
  const logged: string[] = [];
  const scope = Effect.runSync(Scope.make());
  const door = runtime.runSync(
    doorCalls<Launcher>((why, detail) => logged.push(detail ? `${why}\n${detail}` : why)).pipe(
      Scope.provide(scope),
    ),
  );
  const quit = () => Effect.runPromise(Scope.close(scope, Exit.void));
  return { answer: door.answer, door, call: door.call, logged, quit };
}

/** The door alone, asked as one connection of `kind`, Matter's window by
 * default, and as a page on another device (`fromDevice`): what `dispatch`
 * answers. */
function dispatching(kind: Opened = "window") {
  const logged: string[] = [];
  const door = makeDoor<Launcher>((why, detail) => logged.push(detail ? `${why}\n${detail}` : why));
  const open = (as: Opened) =>
    Effect.runSync(
      Connection.make(as, testSides().sides).pipe(Scope.provide(Effect.runSync(Scope.make()))),
    );
  const connection = open(kind);
  const device = open({ device: "a-device" });
  const call = (path: string, ...args: unknown[]) =>
    runtime.runPromise(door.dispatch(connection, path, args));
  const fromDevice = (path: string, ...args: unknown[]) =>
    runtime.runPromise(door.dispatch(device, path, args));
  return { door, call, fromDevice, connection, logged };
}

/** The table's requests the server would act on the computer for: those marked as
 * acting on the desktop, or on the device that asked. */
const DESKTOP = shape()
  .filter((entry) => entry.kind === "request")
  .map((entry) => [entry.global, ...entry.path].join("."))
  .filter((path) => {
    const leaf = leafAt(path);
    return leaf?.kind === "request" && leaf.where !== "server";
  });
const ON_THE_COMPUTER = {
  code: "ON_THE_COMPUTER",
  message: "This is done in Matter on the computer.",
};

/** The failure a call was answered with. */
function failure(answer: Answer) {
  if (answer.ok) throw new Error("Answered with a reply");
  return answer.failure;
}

/** Answered as a bug: a failure without a code, holding none of what went wrong. */
function expectUnexpected(answered: unknown, ...private_: string[]) {
  expect(isIpcFailure(answered)).toBe(true);
  expect(problemOf(answered).code).toBeUndefined();
  for (const each of private_) expect(JSON.stringify(answered)).not.toContain(each);
}

test("the table's requests and reads no handler answers are named, and an answered one isn't", () => {
  const { door } = dispatching();
  expect(door.unanswered()).toContain("matter.quarks.setEnabled");
  expect(door.unanswered()).toContain("matter.person.snapshot");
  expect(door.unanswered()).not.toContain("matter.subscribe");
  door.answer("matter.quarks.setEnabled", () => Effect.succeed({ ok: true, quarks: {} as never }));
  expect(door.unanswered()).not.toContain("matter.quarks.setEnabled");
});

test("a page on another device is refused every entry the server would act on the computer for, the desktop's and the asking device's, before any handler, and Matter's window isn't", async () => {
  const { door, call, fromDevice, logged } = dispatching();
  const ran: string[] = [];
  for (const path of DESKTOP)
    door.answer(path as RequestPath, () => Effect.sync(() => void ran.push(path)) as never);
  expect(DESKTOP).toEqual(
    expect.arrayContaining(["matter.pickDirectory", "matter.openPath", "matter.openExternal"]),
  );
  for (const path of DESKTOP) {
    // Arguments are never read: the junk here would be refused as unreadable.
    expect(await fromDevice(path, { junk: true })).toEqual({
      ok: false,
      failure: expect.objectContaining(ON_THE_COMPUTER),
    });
    expect(await call(path, { junk: true })).not.toEqual({
      ok: false,
      failure: expect.objectContaining({ code: "ON_THE_COMPUTER" }),
    });
  }
  expect(ran).toEqual([]);
  expect(await call("matter.quarks.installFolder")).toEqual({ ok: true, value: undefined });
  expect(ran).toEqual(["matter.quarks.installFolder"]);
  expect(logged).toEqual([]);
});

test("a page on another device may ask a restart into the update ready, but never take an update as Matter's window does", async () => {
  const { door, fromDevice } = dispatching();
  const ran: string[] = [];
  for (const path of [
    "matter.updates.restart",
    "matter.updates.apply",
    "matter.updates.applyReviewed",
  ] as const)
    door.answer(path, () => Effect.sync(() => void ran.push(path)) as never);
  expect(await fromDevice("matter.updates.restart", "2026.12.10.15")).toEqual({
    ok: true,
    value: undefined,
  });
  // The one version shown, and nothing else.
  expect(failure(await fromDevice("matter.updates.restart", "latest"))).toEqual(REFUSED);
  expect(
    failure(await fromDevice("matter.updates.restart", "2026.12.10.15", { how: "install" })),
  ).toEqual(REFUSED);
  for (const path of ["matter.updates.apply", "matter.updates.applyReviewed"] as const)
    expect(failure(await fromDevice(path, { version: "2026.12.10.15", how: "restart" }))).toEqual(
      expect.objectContaining(ON_THE_COMPUTER),
    );
  expect(ran).toEqual(["matter.updates.restart"]);
});

test("a dropped file's bytes are received from Matter's window and a page on another device, never the desk, and bytes over 32 MB never reach the handler", async () => {
  const { door, call, fromDevice } = dispatching();
  const desk = dispatching("desk");
  const received: string[] = [];
  for (const each of [door, desk.door])
    each.answer("matter.files.receive", ({ name }) =>
      Effect.sync(() => {
        received.push(name);
        return { path: `/home/received/1/${name}` };
      }),
    );
  const file = (name: string, size = 1) => ({ name, bytes: new Uint8Array(size) });
  expect(await call("matter.files.receive", file("a.txt"))).toEqual({
    ok: true,
    value: { path: "/home/received/1/a.txt" },
  });
  expect(await fromDevice("matter.files.receive", file("b.txt"))).toMatchObject({ ok: true });
  expect(await desk.call("matter.files.receive", file("c.txt"))).toMatchObject({
    ok: false,
    failure: { code: "NOT_ALLOWED" },
  });
  expect(
    await fromDevice("matter.files.receive", file("huge.bin", ATTACHMENT_MAX_BYTES + 1)),
  ).toEqual({ ok: false, failure: REFUSED });
  expect(await call("matter.files.receive", file("full.bin", ATTACHMENT_MAX_BYTES))).toMatchObject({
    ok: true,
  });
  expect(received).toEqual(["a.txt", "b.txt", "full.bin"]);
});

test("a call reaches its handler with the runtime's services and the connection that asked, and its value is the reply", async () => {
  const { door, call, connection, logged } = dispatching();
  door.answer("matter.pickDirectory", (title) =>
    Effect.gen(function* () {
      const { path } = yield* Launcher;
      return (yield* Connection) === connection ? `${path}:${title}` : "another connection";
    }),
  );
  expect(await call("matter.pickDirectory", "Open")).toEqual({
    ok: true,
    value: "/home/bin/matter-quark:Open",
  });
  expect(logged).toEqual([]);
});

test("arguments that don't fit the entry's schema, and a path the table hasn't, are refused coded before any handler", async () => {
  const { door, call, logged } = dispatching();
  let handled = 0;
  door.answer("matter.quarks.setEnabled", () =>
    Effect.sync(() => {
      handled += 1;
      return { ok: true, quarks: {} as never };
    }),
  );
  for (const args of [[], ["greeter"], ["greeter", "yes"], ["greeter", true, "more"]]) {
    const refused = await call("matter.quarks.setEnabled", ...args);
    expect(refused).toMatchObject({
      ok: false,
      failure: { code: "INVALID_INPUT" },
    });
    expect(isIpcFailure(failure(refused))).toBe(true);
    expect(JSON.stringify(refused)).not.toContain("yes");
  }
  // A push is the server's to send, never a client's to call.
  for (const path of ["matter.quarks.nothing", "matter.quarks.subscribe"])
    expect(await call(path)).toMatchObject({ ok: false, failure: { code: "INVALID_INPUT" } });
  expect(handled).toBe(0);
  expect(logged).toEqual([]);
});

test("the failure a declared one wraps goes to the log, and never to the client", async () => {
  class NotSaved extends matterFailure<NotSaved>()("NOT_SAVED", {
    fields: { cause: Schema.Defect() },
    message: "It couldn't be saved",
  }) {}
  const { door, call, logged } = dispatching();
  const denied = new Error("EACCES: permission denied");
  denied.stack = "Error: EACCES: permission denied\n    at writeWhole (file.ts:9:1)";
  door.answer("matter.person.save", () => Effect.fail(new NotSaved({ cause: denied })));
  expect(await call("matter.person.save", {})).toEqual({
    ok: false,
    failure: { matterFailure: true, code: "NOT_SAVED", message: "It couldn't be saved" },
  });
  expect(logged).toHaveLength(1);
  expect(logged[0]).toContain("matter.person.save failed: NOT_SAVED");
  expect(logged[0]).toContain("writeWhole (file.ts:9:1)");
});

test("a cause holding a declared failure and a defect is answered as the defect", async () => {
  const { door, call, logged } = dispatching();
  door.answer("matter.quarks.setEnabled", () =>
    Effect.failCause(
      Cause.combine(Cause.fail(new Changed({})), Cause.die(new Error("release broke"))),
    ),
  );
  expectUnexpected(
    failure(await call("matter.quarks.setEnabled", "greeter", true)),
    "release broke",
  );
  // The log holds the whole cause: the defect, and the failure beside it.
  expect(logged).toHaveLength(1);
  expect(logged[0]).toContain("release broke");
  expect(logged[0]).toContain("It changed meanwhile");
});

test("a door over a runtime that lacks a handler's service is refused by the types", async () => {
  const { door, connection, logged } = dispatching();
  const lacking = ManagedRuntime.make(Layer.empty);
  door.answer("matter.pickDirectory", () => Effect.as(Effect.service(Launcher), null));
  // This negative type probe deliberately dispatches without the handlers' required service.
  // @ts-expect-error This runtime provides no Launcher, which the door's handlers may ask for.
  // @effect-diagnostics-next-line missingEffectContext:off
  const answered = await lacking.runPromise(door.dispatch(connection, "matter.pickDirectory", []));
  // What the types refuse would be a bug at run time, never an answer.
  expectUnexpected(failure(answered));
  expect(logged).toHaveLength(1);
});

test("as Matter quits, a window's request running is interrupted and answers ABORTED, with no line in the log", async () => {
  const { answer, call, logged, quit } = answering();
  let started = (): void => {};
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  answer("matter.pickDirectory", () => Effect.andThen(Effect.sync(started), Effect.never));
  const answered = call("matter.pickDirectory");
  await running;
  await quit();
  expect(problemOf(await answered)).toMatchObject({ code: "ABORTED" });
  expect(logged).toEqual([]);
});

test("a connection's snapshot holds every read's value, as the connection reads it, and a read is never called", async () => {
  const { door, call, connection } = dispatching();
  door.read(
    "matter.person.snapshot",
    Effect.gen(function* () {
      const { path } = yield* Launcher;
      return { name: (yield* Connection) === connection ? path : "another connection" };
    }),
  );
  expect(await runtime.runPromise(door.snapshot(connection))).toEqual({
    "matter.person.snapshot": { name: "/home/bin/matter-quark" },
  });
  expect(failure(await call("matter.person.snapshot"))).toMatchObject({ code: "INVALID_INPUT" });
});

test("a request that fails reaches the window as what the person reads, never Electron's line or a report", async () => {
  const { answer, call, logged } = answering();
  answer("matter.quarks.setEnabled", () =>
    Effect.fail(
      matterFailureOf({
        code: "QUARK_CHANGED",
        message: "It changed meanwhile",
        guidance: "Look again",
        detail: { report: "/Users/someone/.matter/installed.json" },
      }),
    ),
  );
  const bug = new TypeError("Cannot read properties of undefined (reading 'id')");
  bug.stack = "TypeError: Cannot read properties\n    at whereItBroke (owner.ts:7:3)";
  answer("matter.quarks.cancelInstall", () => Effect.die(bug));
  const coded = await call("matter.quarks.setEnabled", "greeter", true);
  expect(problemOf(coded)).toEqual({
    code: "QUARK_CHANGED",
    message: "It changed meanwhile",
    guidance: "Look again",
  });
  // Its report, which the window never reads, went to the log.
  expect(logged).toHaveLength(1);
  expect(logged[0]).toContain("matter.quarks.setEnabled");
  expect(logged[0]).toContain("/Users/someone/.matter/installed.json");
  const unexpected = await call("matter.quarks.cancelInstall", "i1");
  expect(problemOf(unexpected).message).not.toContain("Cannot read");
  expect(problemOf(unexpected).code).toBeUndefined();
  expect(logged).toHaveLength(2);
  expect(logged[1]).toContain("matter.quarks.cancelInstall");
  expect(logged[1]).toContain("Cannot read properties of undefined");
  // Where it broke is the log's too: the error's own stack.
  expect(logged[1]).toContain("whereItBroke (owner.ts:7:3)");
});

test("optional trailing arguments may be omitted or undefined, but excess arguments and keys are refused", () => {
  const decode = IPC.matter.pickFile.decode;
  expect(decode([])).toEqual([]);
  expect(decode([undefined])).toEqual([undefined]);
  expect(() => decode([{}, undefined])).toThrow(REFUSED);
  expect(() => decode([{ title: "Open", extra: true }])).toThrow(REFUSED);
  expect(IPC.matter.marketplaces.page.decode(["market"])).toEqual(["market"]);
  expect(IPC.matter.marketplaces.page.decode(["market", undefined])).toEqual(["market", undefined]);
});

test("the page gets a key for a signed icon and can never submit its own address", async () => {
  const icons = connectorIcons(() => Effect.succeed({}));
  const icon = "https://files.openai.com/content?id=example&sig=private";
  const list = icons.list("codex", {
    items: [{ id: "first", name: "One", state: "ready", icon }],
  });
  const key = list.items[0]?.icon;
  expect(key).toBeTruthy();
  expect(JSON.stringify(list)).not.toContain("private");
  expect(await Effect.runPromise(icons.read(icon))).toBeNull();
  // Another device refreshed the same directory while this window was open.
  const refreshed = icons.list("codex", {
    items: [{ id: "first", name: "One", state: "ready", icon: `${icon}-renewed` }],
  });
  expect(refreshed.items[0]?.icon).toBe(key);
  icons.list("codex", { items: [], signedOut: true });
  expect(await Effect.runPromise(icons.read(key ?? ""))).toBeNull();
});

test("rows of a kept directory ask for their logos together, by ID and only for known keys", async () => {
  const asked: (readonly string[])[] = [];
  const icons = connectorIcons((ids) =>
    Effect.sync(() => {
      asked.push(ids);
      return {};
    }),
  );
  const { items } = icons.codexDirectory({
    items: ["one", "two", "three"].map((id) => ({ id, name: id, state: "available" })),
  });
  const shown = items.slice(0, 2).map(({ icon }) => icons.read(icon ?? ""));
  await Effect.runPromise(
    Effect.all([...shown, icons.read("three")], { concurrency: "unbounded" }),
  );
  expect(asked).toEqual([["one", "two"]]);
});

test("Integrations accepts named marketplace plugins and refuses paths, flags and extra arguments", async () => {
  const { door, fromDevice } = dispatching();
  door.answer("matter.integrations.change", () => Effect.void);
  const change = (action: unknown) => fromDevice("matter.integrations.change", action);
  const enable = { engine: "codex", kind: "enable", name: "Issues", marketplace: "official" };
  expect((await change(enable)).ok).toBe(true);
  const install = { ...enable, kind: "install" };
  for (const engine of ["codex", "claude"])
    expect((await change({ ...install, engine })).ok).toBe(true);
  const uninstall = { ...install, kind: "uninstall", engine: "codex" };
  for (const action of [uninstall, { ...uninstall, engine: "claude" }])
    expect((await change(action)).ok).toBe(true);
  for (const action of [
    { ...uninstall, name: "--all" },
    { ...uninstall, marketplace: "../bin" },
    { ...uninstall, scope: "project" },
    { ...uninstall, marketplace: undefined },
    // Antigravity's plugins change in its own program.
    { ...install, engine: "antigravity" },
    { ...enable, engine: "antigravity" },
    { ...install, marketplace: "https://other.example" },
    { ...install, marketplace: "--all" },
    { ...install, name: "../bin" },
    { ...install, name: "other@place" },
    { ...install, engine: "pi" },
    { ...install, command: "run" },
    { ...enable, name: "--all" },
    { ...enable, name: "constructor" },
    { ...enable, marketplace: undefined },
    { ...enable, command: "run" },
  ])
    expect(failure(await change(action))).toEqual(REFUSED);
  for (const engine of ["pi", "opencode"])
    expect(failure(await fromDevice("matter.integrations.list", engine))).toEqual(REFUSED);
});

test("app arguments remain JSON records and service inputs refuse non-JSON values", () => {
  const decode = IPC.matterAgent.apps.call.decode;
  const document = "a".repeat(32);
  const input = { list: [1, null, true], omitted: undefined };
  expect(decode([document, "tool", input])[2]).toEqual(input);
  for (const invalid of [[], new Date(), { number: Infinity }, { list: [undefined] }])
    expect(() => decode([document, "tool", invalid])).toThrow(REFUSED);
  const call = { service: "s", member: "m", input: null, run: 1 };
  expect(IPC.matter.call.decode(["quark", call])).toEqual(["quark", call]);
  expect(() => IPC.matter.call.decode(["quark", { ...call, input: new Date() }])).toThrow(REFUSED);
  // Every call from Matter's page names its run: there is no other way in.
  const { run: _, ...unbound } = call;
  expect(() => IPC.matter.call.decode(["quark", unbound])).toThrow(REFUSED);
  expect("callUnbound" in IPC.matter).toBe(false);
});
