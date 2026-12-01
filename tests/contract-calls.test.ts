import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { runQuark } from "../src/testing/index.ts";
import { Total } from "./fixtures/contract-consumer/src/service.ts";
import { Grants } from "./fixtures/contract-provider/src/service.ts";
import { tempFolder } from "./temp-folder.ts";

/** Where each of these fixtures is, as a built package. Main's routing
 * between two quarks is under test: they are built here without their
 * diagnostics, which the build's own tests check. */
const built = (...fixtures: string[]) =>
  Effect.promise(async () => {
    const root = await tempFolder("contract-calls");
    for (const name of fixtures)
      await Effect.runPromise(
        buildQuarkPackage({
          directory: resolve("tests/fixtures", name),
          output: join(root, name),
          typeCheck: false,
        }),
      );
    return (name: string) => join(root, name);
  });

it.live("a consumer calls its provider's contract methods through main", () =>
  Effect.gen(function* () {
    const at = yield* built("contract-provider", "contract-consumer");
    const quark = yield* runQuark({
      folder: at("contract-consumer"),
      providers: [at("contract-provider")],
    });
    expect(yield* quark.call(Total.read)).toBe(3);
    expect(yield* quark.call(Total.read)).toBe(6);
  }),
);

it.live("a provider runs beside the consumer on data files of its own", () =>
  Effect.gen(function* () {
    const at = yield* built("contract-provider", "contract-consumer");
    const quark = yield* runQuark({
      folder: at("contract-consumer"),
      providers: [{ folder: at("contract-provider"), data: { "start.txt": "10" } }],
    });
    expect(yield* quark.call(Total.read)).toBe(13);
  }),
);

it.live("a provider's allowed action is the test's to turn on or off beside the consumer", () =>
  Effect.gen(function* () {
    const at = yield* built("contract-provider", "contract-consumer");
    const quark = yield* runQuark({
      folder: at("contract-consumer"),
      providers: [at("contract-provider")],
      providerPermissions: { "contract-provider": { count: true } },
    });
    expect(yield* quark.call(Grants.counting)).toBe(true);
    yield* quark.permitProvider("contract-provider", "count", false);
    expect(yield* quark.call(Grants.counting)).toBe(false);
  }),
);

it.live("a consumer without its provider answers a coded dependency failure", () =>
  Effect.gen(function* () {
    const at = yield* built("contract-consumer");
    const quark = yield* runQuark({ folder: at("contract-consumer") });
    expect(yield* Effect.flip(quark.call(Total.read))).toMatchObject({
      _tag: "DEPENDENCY_UNAVAILABLE",
      code: "DEPENDENCY_UNAVAILABLE",
      provider: "contract-provider",
      state: "unavailable",
      // Out of the consumer's handler: its call may have run.
      mayHaveRun: true,
    });
  }),
);
