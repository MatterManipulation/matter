import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { afterEach, expect, test, vi } from "vitest";
import type { Installing } from "../src/installer/installs.ts";
import { kitDigest } from "../src/installer/kit.ts";
import { writeSource } from "../src/installer/upstream.ts";
import { buildHostEffect } from "../src/quark-host/host-effect.ts";
import { tempFolder } from "./temp-folder.ts";

const fault = vi.hoisted(() => ({
  kind: "",
  root: "",
  reason: new Error("native refusal"),
  copy: new Error("copy refused"),
  cleanup: new Error("cleanup refused"),
  first: new Error("first path unreadable"),
  second: new Error("second path unreadable"),
  wait: Promise.resolve(),
  firstReady: Promise.resolve(),
  firstBegan: () => {},
  secondBegan: () => {},
}));
afterEach(() => {
  fault.kind = "";
});
vi.mock("node:fs/promises", async (actual) => {
  const fs = await actual<typeof import("node:fs/promises")>();
  return {
    ...fs,
    cp: (...args: Parameters<typeof fs.cp>) =>
      fault.kind === "copy" ? Promise.reject(fault.copy) : fs.cp(...args),
    rm: (...args: Parameters<typeof fs.rm>) =>
      fault.kind === "remove" && String(args[0]) === join(fault.root, "effect")
        ? Promise.reject(fault.reason)
        : fault.kind === "copy" && String(args[0]).includes(".writing-")
          ? Promise.reject(fault.cleanup)
          : fs.rm(...args),
    open: async (...args: Parameters<typeof fs.open>) => {
      const file = await fs.open(...args);
      const path = String(args[0]);
      if (fault.kind === "digest" && path.startsWith(fault.root)) {
        if (basename(path) === "a")
          file.readFile = async () => {
            fault.firstBegan();
            await fault.wait;
            throw fault.first;
          };
        if (basename(path) === "b")
          file.readFile = async () => {
            await fault.firstReady;
            fault.secondBegan();
            throw fault.second;
          };
      }
      return file;
    },
  };
});

for (const kind of ["remove", "build"])
  test(`a shared-Effect ${kind} failure reaches the build script as the native error`, async () => {
    fault.root = await tempFolder("shared-effect-failure");
    fault.kind = kind;
    const build = async () => {
      throw fault.reason;
    };
    await expect(Effect.runPromise(buildHostEffect(build, fault.root, process.cwd()))).rejects.toBe(
      fault.reason,
    );
  });

test("a source export's cleanup failure still takes precedence over its copy failure", async () => {
  const root = await tempFolder("export-failure");
  fault.kind = "copy";
  const ctx = {
    host: {
      installed: Effect.succeed([
        {
          manifest: { id: "fixture", title: "Fixture" },
          source: { kind: "git" },
        },
      ]),
    },
    repositories: { installed: () => Effect.succeed({ folder: join(root, "cached") }) },
  } as unknown as Installing;
  const exit = await Effect.runPromise(
    writeSource(ctx, "fixture", join(root, "out")).pipe(Effect.exit),
  );
  if (Exit.isSuccess(exit)) throw new Error("The copy and cleanup must fail");
  expect(Cause.squash(exit.cause)).toBe(fault.cleanup);
});

test("concurrent digest failures are reported in path order, even when the later read fails first", async () => {
  const root = await tempFolder("digest-failures");
  await mkdir(root, { recursive: true });
  await Promise.all(["a", "b"].map((name) => writeFile(join(root, name), name)));
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  Object.assign(fault, {
    kind: "digest",
    root,
    wait: gate.promise,
    firstReady: first.promise,
    firstBegan: first.resolve,
    secondBegan: second.resolve,
  });
  const digest = Effect.runPromise(kitDigest(root).pipe(Effect.exit));
  await second.promise;
  gate.resolve();
  const exit = await digest;
  if (Exit.isSuccess(exit)) throw new Error("Both reads must fail");
  expect(Cause.squash(exit.cause)).toMatchObject({ cause: fault.first });
});
