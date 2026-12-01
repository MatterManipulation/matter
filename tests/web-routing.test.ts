import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { afterAll, beforeAll } from "vitest";
import { STRICT } from "../src/home/file.ts";
import { startHome } from "../src/home/home-format.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { identityOf } from "../src/quark-host/identity.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import type { WebEvent, WebRequest, WebSurfaceState } from "../src/sdk/web.ts";
import { webRequestSchema } from "../src/sdk/web-schema.ts";
import { HANDLE, PROFILE } from "./fixtures/web-probe/src/service.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { KIT_COMMAND, testHost } from "./host-fixture.ts";
import type { NativeWebHandler } from "./native-handlers.ts";
import { callNow } from "./page-call.ts";

const exec = promisify(execFile);
let packageRoot: string;
beforeAll(async () => {
  packageRoot = await mkdtemp(join(tmpdir(), "matter-web-package-"));
  await exec(process.execPath, [
    KIT_COMMAND,
    "build",
    "tests/fixtures/web-probe",
    "--out",
    join(packageRoot, "package"),
  ]);
});
afterAll(async () => {
  if (packageRoot)
    await Effect.runPromise(
      removeTree(packageRoot).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
});
const fixture = (request: NativeWebHandler) =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-web-"))),
      (root) => removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const home = join(root, "home");
    const quarks = yield* Effect.promise(async () => {
      await startHome(home);
      await installQuark(home, join(packageRoot, "package"), {
        source: { kind: "folder", path: "tests/fixtures/web-probe" },
      });
      return loadInstalledQuarks(home);
    });
    const host = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const host = testHost(quarks, home, { web: { request, release: () => {} } });
        await host.start();
        return host;
      }),
      (host) => Effect.promise(() => host.dispose()),
    );
    const call = (member: string) =>
      Effect.tryPromise({
        try: (signal) => callNow(host, "web-probe", { service: "web-probe.probe", member }, signal),
        catch: (error) => error,
      });
    const [quark] = quarks;
    if (!quark) return yield* Effect.die("No installed quark");
    return { host, call, identity: identityOf(quark), dataDir: quarkDataDir(home, "web-probe") };
  });

it.live("a surface closes with its creating scope, under the channel's installation identity", () =>
  Effect.gen(function* () {
    const requests: WebRequest[] = [];
    const identities: unknown[] = [];
    const { call, identity } = yield* fixture(async (owner, request) => {
      identities.push(owner);
      requests.push(request);
      return request.op === "create" ? HANDLE : undefined;
    });
    expect(yield* call("create")).toBe(HANDLE);
    expect(requests).toEqual([
      { op: "create", profile: PROFILE },
      { op: "close", handle: HANDLE },
    ]);
    expect(identities).toEqual([identity, identity]);
  }),
);

it.live("main refuses malformed requests and a request in a call that has ended", () =>
  Effect.gen(function* () {
    const requests: WebRequest[] = [];
    const { call } = yield* fixture(async (_owner, request) => {
      requests.push(request);
    });
    expect(yield* Effect.flip(call("invalid"))).toMatchObject({
      code: "WEB_FAILED",
      detail: { reason: "INVALID_INPUT" },
    });
    yield* call("remember");
    expect(yield* Effect.flip(call("stale"))).toMatchObject({
      code: "WEB_FAILED",
      detail: { reason: "ABORTED" },
    });
    expect(requests).toEqual([]);
  }),
);

it.live("interrupting a web request aborts main's work", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<AbortSignal>();
    const aborted = yield* Deferred.make<void>();
    const context = yield* Effect.context<never>();
    const run = Effect.runSyncWith(context);
    const runPromise = Effect.runPromiseWith(context);
    const { call } = yield* fixture((_owner, request, signal) => {
      if (request.op === "configure") return runPromise(Deferred.await(entered));
      return new Promise((_resolve) => {
        run(Deferred.succeed(entered, signal));
        signal.addEventListener("abort", () => run(Deferred.succeed(aborted, undefined)), {
          once: true,
        });
      });
    });
    const calling = yield* Effect.forkScoped(call("cancel"));
    const received = yield* Deferred.await(entered);
    yield* Fiber.join(calling);
    yield* Deferred.await(aborted);
    expect(received.aborted).toBe(true);
  }),
);

it.live("surface events cross RPC and update the quark's shared snapshot", () =>
  Effect.gen(function* () {
    const state: WebSurfaceState = {
      handle: HANDLE,
      profile: PROFILE,
      revision: "1",
      attached: true,
      shown: true,
      zoom: 1,
      audible: false,
    };
    let event: WebEvent = { type: "state", state };
    const { host, call, identity } = yield* fixture(async () => {
      host.webEvent(identity, event);
    });
    expect(yield* call("event")).toEqual({ event: [event], also: [event], surfaces: [state] });
    event = { type: "closed", handle: HANDLE, reason: "closed" };
    expect(yield* call("event")).toEqual({ event: [event], also: [event], surfaces: [] });
  }),
);

it.live("stopping the quark aborts web work that is still in main", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<AbortSignal>();
    const aborted = yield* Deferred.make<void>();
    const run = Effect.runSyncWith(yield* Effect.context<never>());
    const { host, call } = yield* fixture(
      (_owner, _request, signal) =>
        new Promise((_resolve) => {
          run(Deferred.succeed(entered, signal));
          signal.addEventListener("abort", () => run(Deferred.succeed(aborted, undefined)), {
            once: true,
          });
        }),
    );
    const calling = yield* Effect.forkScoped(Effect.exit(call("dispatch")));
    const received = yield* Deferred.await(entered);
    yield* Effect.promise(() => host.dispose());
    yield* Deferred.await(aborted);
    expect(received.aborted).toBe(true);
    yield* Fiber.join(calling);
  }),
);

it.live("main refuses a web request made as the quark is stopping", () =>
  Effect.gen(function* () {
    const requests: WebRequest[] = [];
    const { host, dataDir } = yield* fixture(async (_owner, request) => {
      requests.push(request);
    });
    yield* Effect.promise(() => host.dispose());
    expect(yield* Effect.promise(() => readFile(join(dataDir, "stop-web"), "utf8"))).toBe(
      "QUARK_STOPPING",
    );
    expect(requests).toEqual([]);
  }),
);

it("web requests refuse extra fields on the command and its profile", () => {
  const decode = Schema.decodeUnknownSync(webRequestSchema, STRICT);
  const profile = { id: "12345678-1234-4123-8123-123456789abc", kind: "persistent" };
  for (const value of [
    { op: "create", profile },
    { op: "clear-profile", profile },
    { op: "cancel-download", id: "one" },
    { op: "answer", id: "one", answer: { kind: "permission", allow: false } },
  ])
    expect(() => decode({ ...value, extra: true })).toThrow();
  expect(() => decode({ op: "create", profile: { ...profile, extra: true } })).toThrow();
});
