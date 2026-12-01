import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { runQuark } from "../src/testing/index.ts";
import { terminalsService as Terminals } from "./fixtures/terminals/src/service.ts";

it.live("a quark opens a terminal whose shell runs the typed input", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/terminals" });
    expect(yield* quark.call(Terminals.open)).toBe(1);
    expect(quark.opened).toEqual([{ view: "terminal", props: { id: 1 } }]);
    const windows = process.platform === "win32";
    const expected = windows ? "hello-Windows_NT" : "hello-2";
    yield* quark.call(Terminals.write, {
      data: windows ? "echo hello-%OS%\r" : "echo hello-$((1+1))\r",
    });
    expect(
      (yield* quark.until(Terminals.state, (state) => state.printed.includes(expected))).printed,
    ).toContain(expected);
    const first = yield* quark.agent.call(Terminals.which);
    const second = yield* quark.agent.call(Terminals.which);
    expect(first).toMatch(/[0-9a-f-]{36}/);
    expect(second).toMatch(/[0-9a-f-]{36}/);
    expect(first).not.toBe(second);
  }),
);
