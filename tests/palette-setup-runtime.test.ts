import { dirname } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { runQuark } from "../src/testing/index.ts";
import { Docs } from "./fixtures/palette-probe/src/service.ts";
import { loadInstalledQuarks } from "./home.ts";

const folder = "tests/fixtures/palette-probe";
it.effect(
  "the accepted index fits display text, preserves identity and runs places and methods",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder });
      const [installed] = yield* Effect.promise(() =>
        loadInstalledQuarks(dirname(dirname(quark.dataDir))),
      );
      expect(installed?.manifest.commands?.[0]).toMatchObject({
        action: { open: "document", params: { id: "command" } },
      });
      yield* quark.call(Docs.add, { title: "a".repeat(130) });
      expect(quark.palette.entries[0]).toMatchObject({
        id: "document:1",
        title: `${"a".repeat(119)}…`,
        detail: "Folder one",
      });
      yield* quark.palette.run("document:1");
      expect(quark.opened).toContainEqual({ view: "document", props: { id: "1" } });
      yield* quark.palette.run("document:1", "increment");
      expect(yield* quark.read(Docs.count)).toEqual({ value: 1 });
      const failed = yield* Effect.flip(quark.call(Docs.add, { title: "repeat", repeat: true }));
      expect(failed._tag).toBe("INVALID_INPUT");
      expect(quark.palette.entries[0]?.title).toBe(`${"a".repeat(119)}…`);
    }),
);
it.effect("said setup needs are visible and can be cleared", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    expect(quark.setup).toContainEqual({
      page: "connection",
      label: "Choose a connection",
      holds: ["use-key"],
    });
    yield* quark.call(Docs.clear);
    expect(quark.setup.map((need) => need.label)).toEqual(["Set up Access token"]);
    yield* quark.restart;
    expect(quark.setup).toHaveLength(2);
    yield* quark.stop;
    expect(quark.setup.map((need) => need.label)).toEqual(["Set up Access token"]);
  }),
);

it.effect("a need can name a setting's row, as Settings.get takes it", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder, secrets: { token: "already-saved" } });
    yield* quark.call(Docs.needMode);
    expect(quark.setup).toEqual([{ setting: "mode", label: "Choose a mode" }]);
  }),
);

it.effect(
  "an unset required secret holds its action until set, returns on removal and remains while stopped",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder });
      yield* quark.call(Docs.clear);
      expect(quark.setup).toEqual([
        { setting: "token", label: "Set up Access token", holds: ["use-key"] },
      ]);
      expect((yield* Effect.flip(quark.permit("use-key", true)))._tag).toBe(
        "PERMISSION_NEEDS_SETUP",
      );
      yield* quark.call(Docs.setKey, { value: "test-token" });
      expect(quark.setup).toEqual([]);
      yield* quark.permit("use-key", true);
      yield* quark.call(Docs.useKey);
      yield* quark.call(Docs.setKey, { value: "" });
      expect(quark.setup).toHaveLength(1);
      yield* quark.stop;
      expect(quark.setup).toEqual([
        { setting: "token", label: "Set up Access token", holds: ["use-key"] },
      ]);
    }),
);

it.effect("a startup secret satisfies the derived need before the first call", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder, secrets: { token: "already-saved" } });
    expect(quark.setup.map((need) => need.label)).toEqual(["Choose a connection"]);
    yield* quark.call(Docs.clear);
    expect(quark.setup).toEqual([]);
    yield* quark.permit("use-key", true);
    yield* quark.call(Docs.useKey);
  }),
);
