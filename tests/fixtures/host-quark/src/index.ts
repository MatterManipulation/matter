import { spawn } from "node:child_process";
import { appendFileSync, existsSync, watch } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { defineQuark, implement } from "../../../../src/sdk/backend/quark.ts";
import {
  Agents,
  Call,
  Forks,
  Person,
  Poller,
  Quark,
  Secrets,
  State,
  Windows,
} from "../../../../src/sdk/backend/services.ts";
import type { CallAgentChange } from "../../../../src/sdk/call-agent.ts";
import type { JsonValue } from "../../../../src/sdk/json.ts";
import { defineSettings, Setting } from "../../../../src/sdk/settings.ts";
import { fixtureOptions as options } from "./options.ts";
import { Agent, Dependency, Public, Refused, SignIn, Workspace } from "./service.ts";

const until = (folder: string, file: string) =>
  Effect.callback<void>((resume) => {
    const check = () => {
      if (existsSync(join(folder, file))) resume(Effect.void);
    };
    const watcher = watch(folder, check);
    check();
    return Effect.sync(() => watcher.close());
  });
// Adversarial natives exercise main's checks without bypassing the real channel.
const native = (tag: string, payload: object) =>
  Effect.callback<unknown>((resume) => {
    const id = `probe-${crypto.randomUUID()}`;
    const receive = (raw: unknown) => {
      if (!Array.isArray(raw) || raw[0] !== "s") return;
      const reply = raw[1] as {
        requestId?: string;
        exit?: { _tag: string; value?: unknown; cause?: { error?: unknown }[] };
      };
      if (reply.requestId !== id) return;
      resume(
        Effect.succeed(
          reply.exit?._tag === "Success"
            ? { ok: true, value: reply.exit.value }
            : { ok: false, error: reply.exit?.cause?.[0]?.error },
        ),
      );
    };
    process.on("message", receive);
    process.send?.(["c", { _tag: "Request", id, tag, payload, headers: [] }]);
    return Effect.sync(() => {
      process.off("message", receive);
    });
  });
const decision = (ask: Parameters<typeof Person.confirm>[0]) =>
  Person.confirm(ask).pipe(
    Effect.as({ decision: "confirmed" as const }),
    Effect.catchTag("DECLINED", ({ note }) =>
      Effect.succeed({ decision: "cancelled" as const, ...(note === undefined ? {} : { note }) }),
    ),
  );
export default defineQuark({
  services: [Workspace, ...Public, Agent, ...(options.forks ? [Forks] : [])],
  ...(options.secretRow
    ? {
        settings: defineSettings({
          token: Setting.secret({ title: "Token", help: "The fixture's token.", key: "token" }),
        }),
      }
    : {}),
  uses: options.dependency && !options.dependency.undeclared ? [Dependency] : [],
  start: Effect.gen(function* () {
    const quark = yield* Quark;
    const runScope = yield* Effect.scope;
    const status = yield* State.memory(Workspace.status, {
      value: 0,
      pid: process.pid,
      port: 0,
      setting: "",
    });
    const list = yield* State.memory(Workspace.list, { items: [] });
    const heardSecrets: string[] = [];
    const heardAgents: CallAgentChange[] = [];
    const heardLater: (typeof Agent.askAgentBehind.output.Type)[] = [];
    let lateConfirmation: unknown;
    const observers = new Set<() => void>();
    const changed = () => {
      for (const observe of observers) observe();
    };
    const awaitObservation = (ready: () => boolean) =>
      Effect.callback<void>((resume) => {
        const observe = () => {
          if (ready()) resume(Effect.void);
        };
        observers.add(observe);
        observe();
        return Effect.sync(() => {
          observers.delete(observe);
        });
      });
    let refused: string | undefined;
    let waiting = 0;
    let cancellations = 0;
    let paced = 0;
    const paceReady = yield* Deferred.make<void>();
    const forkGets: string[] = [];
    const releases: Deferred.Deferred<void>[] = [];
    const drops: Fiber.Fiber<unknown, unknown>[] = [];
    const hold = Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      releases.push(gate);
      waiting++;
      changed();
      yield* Deferred.await(gate).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            waiting--;
          }),
        ),
      );
    });
    const wait = Effect.fn(function* () {
      waiting++;
      changed();
      return yield* Effect.never.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            waiting--;
            cancellations++;
            changed();
          }),
        ),
      );
    });
    const getState = Effect.fn(function* () {
      return {
        ...(yield* status.get),
        ...(refused === undefined ? {} : { refused }),
        waiting,
        cancellations,
        marker: options.marker ?? "",
      };
    });
    yield* Effect.promise(() => mkdir(quark.dataDir, { recursive: true }));
    const journal = options.journalAt ?? join(quark.dataDir, "journal.txt");
    /** What `record` and `recordAsking` ran, in order. */
    const calls = join(quark.dataDir, "calls.txt");
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        if (options.journal) appendFileSync(journal, `stop ${options.marker ?? ""}\n`);
        if (options.cleanupFails) return yield* Effect.die(new Error("cleanup refused"));
        if (options.cleanupHangs) return yield* Effect.never;
        if (options.cleanupWaitsFor)
          yield* until(dirname(options.cleanupWaitsFor), basename(options.cleanupWaitsFor));
      }),
    );
    if (options.journal) appendFileSync(journal, `start ${options.marker ?? ""}\n`);
    const saved = yield* Effect.promise(async () => {
      try {
        return JSON.parse(await readFile(join(quark.dataDir, "setting.json"), "utf8")) as string;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return "";
      }
    });
    yield* status.change((draft) => {
      draft.setting = saved;
    });
    yield* Stream.runForEach((yield* Secrets).changes, (key) =>
      Effect.sync(() => {
        heardSecrets.push(key);
      }),
    ).pipe(Effect.forkScoped);
    yield* Stream.runForEach((yield* Agents).changes, (change) =>
      Effect.sync(() => {
        heardAgents.push(change);
        changed();
      }),
    ).pipe(Effect.forkScoped);
    if (options.paced) {
      const _checkPaced = yield* Poller.every(
        10000,
        Effect.sync(() => {
          paced++;
          changed();
        }),
      );
      // This later pace runs off screen because it tells its outcome. Its
      // first check follows the earlier pace reaching its visibility gate.
      const _checkReady = yield* Poller.every(10000, Deferred.succeed(paceReady, undefined), {
        tell: () => Effect.void,
      });
    }
    const dependency =
      options.dependency && !options.dependency.undeclared ? yield* Dependency : undefined;
    if (dependency) {
      let connected = false;
      yield* dependency.availability.pipe(
        Stream.switchMap((availability) => {
          if (availability !== "connected")
            return connected ? Stream.make({ value: null }) : Stream.empty;
          connected = true;
          return dependency.status.pipe(
            Stream.map(({ value }) => ({ value })),
            Stream.catch(() => Stream.make({ value: null })),
          );
        }),
        Stream.runForEach((value) =>
          status.change((draft) => {
            draft.value = value.value;
          }),
        ),
        Effect.forkScoped,
      );
      if (options.cleanupDependency)
        yield* Effect.addFinalizer(() =>
          dependency.saveSetting({ value: "consumer released" }).pipe(Effect.orDie),
        );
    }
    if (options.activation === "throw") return yield* Effect.die(new Error("startup failed"));
    if (options.activation === "coded") return yield* new SignIn({});
    if (options.activation === "hang") return yield* Effect.never;
    if (options.activation === "delay" || options.activation === "gated")
      yield* until(quark.dataDir, "release");
    if (options.secretAtStart) yield* Secrets.get("token");
    const increment = Effect.fn(function* ({ amount }: { amount: number }) {
      yield* status.change((draft) => {
        draft.value = (draft.value ?? 0) + amount;
      });
      return (yield* status.get).value ?? 0;
    });
    const saveSetting = Effect.fn(function* ({ value }: { value: string }) {
      yield* Effect.promise(() =>
        writeFile(join(quark.dataDir, "setting.json"), JSON.stringify(value)),
      );
      yield* status.change((draft) => {
        draft.setting = value;
      });
    });
    const confirmedIncrement = Effect.fn(function* (input: { amount: number }) {
      yield* Person.confirm({ title: "Add?", rows: [], confirmLabel: "Add" });
      return yield* increment(input);
    });
    const item = (index: number) => ({
      id: `item-${String(index).padStart(6, "0")}`,
      title: `Item number ${index} of the list`,
      done: index % 3 === 0,
      count: index,
      tags: ["alpha", "beta"],
    });
    const workspace = {
      status,
      list,
      getState,
      sendRaw: Effect.fn(function* ({ message }: { message: string }) {
        yield* Effect.sync(() => process.send?.(["e", JSON.parse(message)]));
      }),
      awaitCalls: Effect.fn("Workspace.awaitCalls")(function* (input: {
        waiting: number;
        cancellations: number;
      }) {
        yield* awaitObservation(
          () => waiting === input.waiting && cancellations === input.cancellations,
        );
      }),
      awaitAgentGone: Effect.fn("Workspace.awaitAgentGone")(function* ({
        agent,
      }: {
        agent: string;
      }) {
        yield* awaitObservation(() =>
          heardAgents.some((change) => change.agent === agent && "gone" in change),
        );
        return heardAgents;
      }),
      increment,
      saveSetting,
      wait,
      confirmedIncrement,
      relayConfirmedIncrement: Effect.fn(function* (input: { amount: number }) {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.confirmedIncrement(input);
      }),
      getSecret: Effect.fn(function* ({ key }: { key: string }) {
        return Option.match(yield* Secrets.get(key), {
          onNone: () => null,
          onSome: Redacted.value,
        });
      }),
      setSecret: Effect.fn(function* ({ key, value }: { key: string; value: string }) {
        yield* Secrets.set(key, Redacted.make(value));
      }),
      deleteSecret: Effect.fn(function* ({ key }: { key: string }) {
        yield* Secrets.remove(key);
      }),
      heardSecrets: Effect.fn(function* () {
        yield* Effect.void;
        return [...heardSecrets];
      }),
      // An adversarial request uses the real RPC lane, with a foreign identity in the payload.
      spoofSecretScope: Effect.fn(function* () {
        return yield* Effect.callback<{ ok: boolean; code: string | null }>((resume) => {
          const id = `spoof-${crypto.randomUUID()}`;
          const receive = (raw: unknown) => {
            if (!Array.isArray(raw) || raw[0] !== "s") return;
            const reply = raw[1] as {
              requestId?: string;
              exit?: { _tag: string; cause?: { error?: { code?: string } }[] };
            };
            if (reply.requestId !== id) return;
            resume(
              Effect.succeed({
                ok: reply.exit?._tag === "Success",
                code: reply.exit?.cause?.[0]?.error?.code ?? null,
              }),
            );
          };
          process.on("message", receive);
          process.send?.([
            "c",
            {
              _tag: "Request",
              id,
              tag: "Secret",
              payload: { request: { quarkId: "uninstalled", action: "get", key: "database" } },
              headers: [],
            },
          ]);
          return Effect.sync(() => {
            process.off("message", receive);
          });
        });
      }),
      whoCalled: Effect.fn(function* () {
        const { caller } = yield* Call;
        return caller.kind === "quark" ? { quark: caller.quark, title: caller.title } : null;
      }),
      agentBehind: Effect.fn(function* () {
        return (yield* Call).agent ?? null;
      }),
      callAuthority: Effect.fn(function* () {
        const call = yield* Call;
        return {
          ownAgent: call.ownAgent ?? null,
          caller: call.caller.kind,
          agent: call.agent ?? null,
          heard: Object.keys(call.agent ?? {}).sort(),
        };
      }),
      fail: Effect.fn(function* () {
        return yield* new Refused({ limit: 3 });
      }),
      crash: Effect.fn(function* () {
        setImmediate(() => {
          throw new Error("fixture crashed");
        });
      }),
      writeAndCrash: Effect.fn(function* ({ file }: { file: string }) {
        yield* Effect.promise(() => writeFile(file, "written"));
        process.exit(1);
      }),
      block: Effect.fn(function* () {
        // Main acknowledges the barrier before this process blocks, without
        // spending a CPU core while the test drives its watchdog.
        yield* native("Log", { level: "info", message: "Blocking event loop" });
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      }),
      burst: Effect.fn(function* ({ count }: { count: number }) {
        for (let n = 0; n < count; n++)
          yield* status.change((draft) => {
            draft.value = (draft.value ?? 0) + 1;
          });
        return (yield* status.get).value ?? 0;
      }),
      sql: Effect.fn(function* () {
        yield* Effect.void;
        const Database = createRequire(import.meta.url)(
          "better-sqlite3",
        ) as typeof import("better-sqlite3");
        const db = new Database(":memory:");
        try {
          return db.prepare("SELECT 42 AS n").get() as { n: number };
        } finally {
          db.close();
        }
      }),
      startChild: Effect.fn(function* () {
        const child = yield* Effect.acquireRelease(
          Effect.sync(() =>
            spawn(
              process.execPath,
              [
                "-e",
                'require("node:net").createServer().listen(0,"127.0.0.1",function(){process.stdout.write(String(this.address().port))})',
              ],
              {
                stdio: ["ignore", "pipe", "ignore"],
                env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
              },
            ),
          ),
          (child) =>
            Effect.sync(() => {
              child.kill("SIGTERM");
            }),
        ).pipe(Effect.provideService(Scope.Scope, runScope));
        const port = yield* Effect.promise(
          () =>
            new Promise<number>((resolve, reject) => {
              child.stdout?.once("data", (data) => resolve(Number(data.toString().trim())));
              child.once("error", reject);
            }),
        );
        yield* status.change((draft) => {
          draft.port = port;
        });
        return yield* status.get;
      }),
      confirm: Effect.fn(function* (ask: Parameters<typeof Person.confirm>[0]) {
        return yield* decision(ask);
      }),
      confirmLater: Effect.fn(function* (ask: Parameters<typeof Person.confirm>[0]) {
        const call = yield* Call;
        yield* Quark.background(
          Effect.gen(function* () {
            yield* until(quark.dataDir, "release-later");
            lateConfirmation = yield* native("Confirm", { call: call.id, input: ask });
            changed();
          }),
        );
      }),
      lateConfirmation: Effect.fn(function* () {
        yield* awaitObservation(() => lateConfirmation !== undefined);
        return Schema.decodeUnknownSync(Workspace.lateConfirmation.output)(lateConfirmation);
      }),
      confirmIgnoringSignal: Effect.fn(function* (ask: Parameters<typeof Person.confirm>[0]) {
        return yield* decision(ask);
      }),
      confirmThenAllowed: Effect.fn(function* (ask: Parameters<typeof Person.confirm>[0]) {
        return {
          ...(yield* decision(ask)),
          allowed: yield* Quark.allowed(options.permission ?? ""),
        };
      }),
      confirmWhenReleased: Effect.fn(function* (ask: Parameters<typeof Person.confirm>[0]) {
        yield* hold;
        return yield* decision(ask);
      }),
      confirmTwice: Effect.fn(function* () {
        const one = yield* decision({ title: "One?", rows: [], confirmLabel: "Yes" }).pipe(
          Effect.forkScoped,
        );
        drops.push(one);
        yield* Effect.yieldNow;
        const two = yield* decision({ title: "Two?", rows: [], confirmLabel: "Yes" });
        return [yield* Fiber.join(one), two];
      }),
      dropOne: Effect.fn(function* () {
        for (const fiber of drops.splice(0)) yield* Fiber.interrupt(fiber);
      }),
      confirmAndReturn: Effect.fn(function* () {
        yield* decision({ title: "Later?", rows: [], confirmLabel: "Yes" }).pipe(Effect.forkScoped);
        yield* hold;
        return null;
      }),
      release: Effect.fn(function* () {
        for (const gate of releases.splice(0)) yield* Deferred.succeed(gate, undefined);
      }),
      open: Effect.fn(function* () {
        yield* Windows.open({ name: "main", title: "Main", params: Schema.Struct({}) }, {});
        return "opened";
      }),
      openLater: Effect.fn(function* () {
        const result = Schema.decodeUnknownSync(Agent.rawDependency.output)(
          yield* native("Open", {
            call: "ended-call",
            place: { view: "main" },
          }),
        );
        refused = result.error?.code;
      }),
      notify: Effect.fn(function* ({
        place,
        ...input
      }: {
        title: string;
        body?: string;
        key?: string;
        place?: { view: string; params?: Record<string, number> };
      }) {
        // A place by a name of the test's, as a view's ref names it.
        yield* Person.notify({
          ...input,
          ...(place ? { place: { kind: "place" as const, ...place } } : {}),
        });
        return null;
      }),
      notifyAgent: Effect.fn(function* ({ text }: { text: string }) {
        yield* Agents.tell("matter", text);
        return "sent" as const;
      }),
      tellAgent: Effect.fn(function* ({ text }: { text: string }) {
        const agent = (yield* Call).agent;
        if (agent) yield* Agents.tell(agent, text);
        return "sent" as const;
      }),
      heardAgents: Effect.fn(function* () {
        yield* Effect.void;
        return heardAgents;
      }),
      heardLater: Effect.fn(function* () {
        yield* Effect.void;
        yield* awaitObservation(() => heardLater.length > 0);
        return heardLater;
      }),
      log: Effect.fn(function* ({
        level,
        message,
        fields,
        big,
      }: {
        level: string;
        message: string;
        fields?: { app?: string; at?: number };
        big?: boolean;
      }) {
        const log =
          level === "error"
            ? Effect.logError
            : level === "warn"
              ? Effect.logWarning
              : Effect.logInfo;
        yield* log(message).pipe(
          Effect.annotateLogs({ ...fields, ...(big ? { big: 12345678901234567890n } : {}) }),
        );
      }),
      flood: Effect.fn(function* ({ count }: { count: number }) {
        for (let n = 0; n < count; n++) yield* Effect.log(`entry ${n}`);
      }),
      listSeed: Effect.fn(function* ({ n }: { n: number }) {
        yield* list.set({ items: Array.from({ length: n }, (_, index) => item(index)) });
      }),
      listEdit: Effect.fn(function* ({ index }: { index: number }) {
        yield* list.change((draft) => {
          const row = draft.items[index] as ReturnType<typeof item>;
          row.count++;
        });
      }),
      listSet: Effect.fn(function* ({ index }: { index: number }) {
        yield* list.change((draft) => {
          (draft.items[index] as ReturnType<typeof item>).count++;
        });
      }),
      listAppend: Effect.fn(function* () {
        yield* list.change((draft) => {
          draft.items.push(item(draft.items.length));
        });
      }),
      listRows: Effect.fn(function* ({
        kind,
      }: {
        kind: "species" | "subclass" | "mapped" | "hidden";
      }) {
        return yield* Effect.sync(() => {
          class Rows extends Array<number> {
            static get [Symbol.species]() {
              return Array;
            }
          }
          class Kept extends Array<number> {}
          const mapping = (rows: number[], values: number[]) =>
            Object.defineProperty(rows, "map", { value: () => values });
          return {
            rows: {
              species: Rows.of(1, 2),
              subclass: Kept.of(1, 2),
              mapped: mapping([1, 2], [Number.NaN]),
              hidden: mapping([Number.NaN], [1, 2]),
            }[kind],
          };
        });
      }),
      listRead: Effect.fn(function* () {
        return yield* list.get;
      }),
    };
    const readAgent = Effect.fn(function* () {
      for (const { image, audience } of options.mcp?.pictures ?? [])
        yield* Call.attach({
          image: Buffer.from(image, "base64"),
          mimeType: "image/png",
          ...(audience ? { audience } : {}),
        });
      return options.mcp ? (options.mcp.result as JsonValue) : yield* getState();
    });
    const agent = {
      get: readAgent,
      getState: readAgent,
      createProject: ({ name }: { name: string }) => Effect.succeed(name),
      toolCall: Effect.fn("Agent.toolCall")(function* () {
        return (yield* Call).toolCall ?? null;
      }),
      nothing: Effect.fn(function* () {}),
      agentHere: workspace.agentBehind,
      open: workspace.open,
      confirmThenOpen: Effect.fn(function* () {
        yield* Person.confirm({ title: "Open it?", rows: [], confirmLabel: "Open" });
        return yield* workspace.open();
      }),
      authorityHere: workspace.callAuthority,
      tellAgent: workspace.tellAgent,
      wait,
      big: Effect.fn(function* () {
        yield* Effect.void;
        return { text: "x".repeat(1100000) };
      }),
      ship: Effect.fn(function* () {
        yield* Person.confirm({ title: "Ship it?", rows: [], confirmLabel: "Ship" });
        return { shipped: true as const };
      }),
      deploy: Effect.fn(function* () {
        yield* Person.confirm({ title: "Deploy web-app?", rows: [], confirmLabel: "Deploy" });
        return { deployed: "web-app" as const };
      }),
      declineThenTwo: Effect.fn(function* () {
        yield* decision({ title: "First?", rows: [], confirmLabel: "Yes" });
        return yield* workspace.confirmTwice();
      }),
      askFirst: Effect.fn(function* () {
        yield* Person.confirm({ title: "Chart it?", rows: [], confirmLabel: "Chart" });
        return (options.mcp?.result as JsonValue) ?? null;
      }),
      forkGets: Effect.fn(function* () {
        return yield* Effect.sync(() => [...forkGets]);
      }),
      paced: Effect.fn(function* () {
        yield* Deferred.await(paceReady);
        return paced;
      }),
      awaitPaced: Effect.fn(function* () {
        yield* awaitObservation(() => paced > 0);
        return paced;
      }),
      askWhoCalled: Effect.fn("Fixture.askWhoCalled")(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.whoCalled();
      }),
      askAgentBehind: Effect.fn("Fixture.askAgentBehind")(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.agentBehind();
      }),
      askAuthority: Effect.fn(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.callAuthority();
      }),
      openDependency: Effect.fn("Fixture.openDependency")(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.open();
      }),
      rawDependency: Effect.fn(function* () {
        return Schema.decodeUnknownSync(Agent.rawDependency.output)(
          yield* native("Use", {
            use: crypto.randomUUID(),
            provider: options.dependency?.quark,
            service: `${options.dependency?.service}@${options.dependency?.version ?? 1}`,
            member: "getState",
          }),
        );
      }),
      rawDependencyInCall: Effect.fn(function* () {
        const { id } = yield* Call;
        return Schema.decodeUnknownSync(Agent.rawDependencyInCall.output)(
          yield* native("Use", {
            use: crypto.randomUUID(),
            provider: options.dependency?.quark,
            service: `${options.dependency?.service}@1`,
            member: "getState",
            during: id,
          }),
        );
      }),
      rawDependencyDuring: Effect.fn(function* () {
        return Schema.decodeUnknownSync(Agent.rawDependencyDuring.output)(
          yield* native("Use", {
            use: crypto.randomUUID(),
            provider: options.dependency?.quark,
            service: `${options.dependency?.service}@${options.dependency?.version ?? 1}`,
            member: "getState",
            during: "ended-call",
          }),
        );
      }),
      openDependencyLater: Effect.fn(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        yield* Quark.background(dependency.openLater());
      }),
      askAgentBehindLaterAsQuark: Effect.fn(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        yield* Quark.background(
          Effect.gen(function* () {
            yield* until(quark.dataDir, "release-later");
            heardLater.push(yield* dependency.agentBehind());
            changed();
          }),
        );
        const result = yield* native("Open", { call: "ended-call", place: { view: "main" } });
        const parsed = Schema.decodeUnknownSync(Agent.rawDependency.output)(result);
        return parsed.error?.code ?? "opened";
      }),
      writeDependency: Effect.fn("Fixture.writeDependency")(function* (input: { file: string }) {
        if (!dependency) return yield* Effect.die("No dependency");
        yield* dependency.writeAndCrash(input);
      }),
      confirmTwiceThenWait: Effect.fn("Fixture.confirmTwiceThenWait")(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        yield* dependency.confirmTwice().pipe(Effect.ignore);
        return yield* wait();
      }),
      confirmAndReturnThenWait: Effect.fn("Fixture.confirmAndReturnThenWait")(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        yield* dependency.confirmAndReturn();
        yield* status.change((draft) => {
          draft.value = (draft.value ?? 0) + 1;
        });
        return yield* wait();
      }),
      confirmBesideDependency: Effect.fn("Fixture.confirmBesideDependency")(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        yield* Effect.all(
          [
            decision({ title: "Own?", rows: [], confirmLabel: "Yes" }),
            dependency.confirmTwice(),
            dependency.confirmWhenReleased({ title: "Three?", rows: [], confirmLabel: "Yes" }),
          ],
          { concurrency: 3 },
        );
        return null;
      }),
      tryConfirmedIncrementDependency: Effect.fn("Fixture.tryConfirmedIncrementDependency")(
        function* () {
          if (!dependency) return yield* Effect.die("No dependency");
          return yield* dependency
            .confirmedIncrement({ amount: 1 })
            .pipe(
              Effect.catch((error) => Effect.succeed({ code: error.code, message: error.message })),
            );
        },
      ),
      readDependency: Effect.fn(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.getState();
      }),
      awaitDependency: Effect.fn(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.getState();
      }),
      incrementDependency: Effect.fn(function* (input: { amount: number }) {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.increment(input);
      }),
      confirmedIncrementDependency: workspace.relayConfirmedIncrement,
      relayDependency: workspace.relayConfirmedIncrement,
      waitDependency: Effect.fn(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        yield* dependency.wait();
      }),
      failDependency: Effect.fn(function* () {
        if (!dependency) return yield* Effect.die("No dependency");
        return yield* dependency.fail().pipe(
          Effect.as(null),
          Effect.catchTag("FIXTURE_REFUSED", (error) =>
            Effect.succeed(
              Schema.decodeUnknownSync(Agent.failDependency.output)({
                code: error.code,
                message: error.message,
                guidance: error.guidance,
                detail: error.detail,
              }),
            ),
          ),
        );
      }),
    };
    return [
      implement(Workspace, workspace),
      ...Public.map((token) => implement(token, workspace)),
      implement(Agent, {
        ...agent,
        record: (input: { name: string; token?: string }) =>
          Effect.sync(() => {
            appendFileSync(calls, `ran ${JSON.stringify(input)}\n`);
            return input.name;
          }),
        recordAsking: Effect.fn(function* (input: { name: string }) {
          appendFileSync(calls, `started ${input.name}\n`);
          yield* Person.confirm({
            title: `Record ${input.name}?`,
            rows: [],
            confirmLabel: "Record",
          });
          appendFileSync(calls, `ran ${JSON.stringify(input)}\n`);
          return input.name;
        }),
      }),
      ...(options.forks
        ? [
            implement(Forks, {
              fork: Effect.fn(function* ({ from, name }: { from: string; name: string }) {
                const key = `${from}-fork`;
                yield* Agents.open({ key, name, folder: quark.dataDir });
                forkGets.push("found");
                return { key };
              }),
            }),
          ]
        : []),
    ];
  }),
});
