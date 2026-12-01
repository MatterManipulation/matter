import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { test } from "vitest";
import { STRICT } from "../src/home/file.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { Person } from "../src/home/person.ts";
import { personLine } from "../src/sdk/person.ts";
import { personSchema } from "../src/sdk/person-schema.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const loadPerson = (home: string) =>
  Person.use((s) => s.current).pipe(Effect.provide(onHome(home, Person.layer)));
const savePerson = (home: string, raw: unknown) =>
  Schema.decodeUnknownEffect(personSchema)(raw, STRICT).pipe(
    Effect.flatMap((said) => Person.use((s) => s.save(said))),
    Effect.provide(onHome(home, Person.layer)),
  );

it.effect("a home where nothing was said has no person", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("person"));
    expect(yield* loadPerson(home)).toEqual({});
  }),
);

it.effect("what the person said is kept trimmed, each part only once said", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("person"));
    expect(yield* savePerson(home, { name: "  Ada ", codes: false })).toEqual({
      name: "Ada",
      codes: false,
    });
    expect(
      JSON.parse(yield* Effect.promise(() => readFile(join(home, "person.json"), "utf8"))),
    ).toEqual({
      name: "Ada",
      codes: false,
    });
    expect(yield* loadPerson(home)).toEqual({ name: "Ada", codes: false });
  }),
);

it.effect("a part past its limit, or empty, isn't kept", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("person"));
    expect(yield* Effect.flip(savePerson(home, { name: "x".repeat(81) }))).toBeDefined();
    expect(yield* Effect.flip(savePerson(home, { work: "   " }))).toBeDefined();
    expect(yield* Effect.flip(savePerson(home, { name: "Ada", age: 30 }))).toBeDefined();
    yield* Effect.promise(() =>
      expect(readFile(join(home, "person.json"))).rejects.toMatchObject({ code: "ENOENT" }),
    );
  }),
);

it.effect("a file that can't be read is a coded failure, left as it is", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("person"));
    yield* Effect.promise(() => writeFile(join(home, "person.json"), "{ nope"));
    expect(
      yield* Effect.flip(
        HomeFiles.use((files) => files.read("person.json", personSchema)).pipe(
          Effect.provide(onHome(home, HomeFiles.layer)),
        ),
      ),
    ).toMatchObject({ code: "HOME_FILE_UNREADABLE" });
    expect(yield* Effect.promise(() => readFile(join(home, "person.json"), "utf8"))).toBe("{ nope");
  }),
);

test.each([
  [{}, undefined],
  [{ name: "Ada" }, "The person: Ada."],
  [{ work: "architect at a small studio" }, "The person: architect at a small studio."],
  [
    { name: "Ada", work: "architect at a small studio", codes: false },
    "The person: Ada, architect at a small studio; doesn't write code, so keep code and technical steps out of sight unless asked.",
  ],
  [{ name: "Linus", codes: true }, "The person: Linus; writes code."],
  [{ codes: true }, "The person: writes code."],
])("agents hear %j as %j", (person, line) => {
  expect(personLine(person)).toBe(line);
});

it.effect("a person's limits count code points after trimming", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("person"));
    const person = { name: "😀".repeat(80), work: "😀".repeat(200) };
    expect(yield* savePerson(home, { name: ` ${person.name} `, work: ` ${person.work} ` })).toEqual(
      person,
    );
    expect(yield* loadPerson(home)).toEqual(person);
    expect(yield* Effect.flip(savePerson(home, { name: `${person.name}😀` }))).toBeDefined();
    expect(yield* Effect.flip(savePerson(home, { work: `${person.work}😀` }))).toBeDefined();
  }),
);
