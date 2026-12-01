import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import type { Native } from "../src/quark-host/quark-natives.ts";
import { quarkWeb } from "../src/quark-host/quark-web.ts";
import type { WebRequest } from "../src/sdk/web.ts";
import { HANDLE, PROFILE } from "./fixtures/web-probe/src/service.ts";

const closeSurface = (failure?: { code: string; message: string }) =>
  Effect.gen(function* () {
    const logged: unknown[] = [];
    const native = {
      Web: ({ request }: { request: WebRequest }) =>
        request.op === "create"
          ? Effect.succeed({ value: HANDLE })
          : failure
            ? Effect.fail(failure)
            : Effect.succeed({ value: undefined }),
    } as unknown as Native;
    const handle = yield* Effect.scoped(
      Effect.gen(function* () {
        const web = yield* quarkWeb(() => native);
        return yield* web.service.create(PROFILE);
      }),
    ).pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ logLevel, message }) => logged.push({ logLevel, message }))]),
      ),
    );
    return { handle, logged };
  });

it.effect("a surface released after Matter asked the quark to stop leaves no warning", () =>
  Effect.gen(function* () {
    expect(
      yield* closeSurface({ code: "QUARK_STOPPING", message: "The quark is stopping." }),
    ).toEqual({
      handle: HANDLE,
      logged: [],
    });
  }),
);

it.effect("a real failure to close a running quark's surface stays in its log", () =>
  Effect.gen(function* () {
    const result = yield* closeSurface({
      code: "WEB_LOST",
      message: "The surface could not close.",
    });
    expect(result.handle).toBe(HANDLE);
    expect(result.logged).toEqual([
      {
        logLevel: "Warn",
        message: ["A web surface could not close", expect.objectContaining({ reason: "WEB_LOST" })],
      },
    ]);
  }),
);

it.effect("a surface that closes normally leaves no warning", () =>
  Effect.gen(function* () {
    expect(yield* closeSurface()).toEqual({ handle: HANDLE, logged: [] });
  }),
);
