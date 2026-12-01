// A computer's icon: the kind its system gives it until the person picks
// one, kept in `computer.json` beside its name only once picked, and told to
// every connection as a rename is.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Computer } from "../src/contract/computers.ts";
import { PLATFORM, ThisComputer } from "../src/home/computer.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { COMPUTER_ICON_LABELS, COMPUTER_ICONS, detectedIcon } from "../src/sdk/computer-icons.ts";
import { tempFolder } from "./temp-folder.ts";

const KEPT = { id: "00000000-0000-4000-8000-000000000001", name: "studio" };

const thisComputer = (home: string) =>
  ThisComputer.layer.pipe(Layer.provideMerge(HomeFiles.layer), Layer.provide(Home.layerTest(home)));

const keptIn = (home: string) =>
  Effect.promise(
    async () => JSON.parse(await readFile(join(home, "computer.json"), "utf8")) as unknown,
  );

it("a computer's system gives it a server's icon on Linux, the desktop's on every other", () => {
  expect(detectedIcon("linux-arm64")).toBe("server");
  expect(detectedIcon("linux-x64")).toBe("server");
  expect(detectedIcon("darwin-arm64")).toBe("desktop");
  expect(detectedIcon("win32-x64")).toBe("desktop");
});

it("a picker names each kind apart", () => {
  const names = COMPUTER_ICONS.map((icon) => COMPUTER_ICON_LABELS[icon]);
  expect(names.every((name) => name.trim() !== "")).toBe(true);
  expect(new Set(names).size).toBe(COMPUTER_ICONS.length);
});

it.effect(
  "a home that keeps no icon reads with its system's; a picked one is kept, told and read again, and picking the system's keeps none",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("computer-icon"));
      yield* Effect.promise(() => writeFile(join(home, "computer.json"), JSON.stringify(KEPT)));
      const detected = detectedIcon(PLATFORM);
      const other = detected === "server" ? "laptop" : "server";
      yield* Effect.gen(function* () {
        const self = yield* ThisComputer;
        expect(yield* self.now).toMatchObject({ ...KEPT, icon: detected });
        const told: Computer[] = [];
        yield* self.heard((computer) => void told.push(computer));
        expect(yield* self.change({ icon: other })).toMatchObject({ ...KEPT, icon: other });
        expect(yield* keptIn(home)).toEqual({ ...KEPT, icon: other });
        expect(told.map(({ icon }) => icon)).toEqual([other]);
        // A rename keeps the icon picked.
        yield* self.change({ name: "workshop" });
        expect(yield* keptIn(home)).toEqual({ ...KEPT, name: "workshop", icon: other });
      }).pipe(Effect.scoped, Effect.provide(thisComputer(home)));
      // Read again as Matter starts: the pick stands.
      yield* Effect.gen(function* () {
        const self = yield* ThisComputer;
        expect((yield* self.now).icon).toBe(other);
        yield* self.change({ icon: detected });
        expect(yield* keptIn(home)).toEqual({ ...KEPT, name: "workshop" });
        expect((yield* self.now).icon).toBe(detected);
      }).pipe(Effect.provide(thisComputer(home)));
    }),
);

it.effect(
  "a name pairing would refuse is refused before it is kept: a break of any kind, a control character; one cut to its length ends in no space",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("computer-name"));
      yield* Effect.promise(() => writeFile(join(home, "computer.json"), JSON.stringify(KEPT)));
      yield* Effect.gen(function* () {
        const self = yield* ThisComputer;
        for (const name of [
          "a\nb",
          "a\r\nb",
          "a\tb",
          "a\u0000b",
          "a\u0085b",
          "a\u2028b",
          "a\u2029b",
        ])
          expect(yield* Effect.flip(self.change({ name }))).toMatchObject({
            code: "COMPUTER_NAME_NOT_ONE_LINE",
          });
        expect(yield* keptIn(home)).toEqual(KEPT);
        expect((yield* self.now).name).toBe("studio");
        // At its edges a break is trimmed, as a space is.
        expect((yield* self.change({ name: " attic\n" })).name).toBe("attic");
        // The 64th character a space: the name ends before it.
        expect((yield* self.change({ name: `${"x".repeat(63)} y` })).name).toBe("x".repeat(63));
      }).pipe(Effect.provide(thisComputer(home)));
    }),
);
