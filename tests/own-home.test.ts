import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test, vi } from "vitest";
import { ownHome } from "../src/sdk/build/own-home.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { tempFolder } from "./temp-folder.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const refusal = (home: string, selected: string) => {
  vi.stubEnv("MATTER_HOME", selected);
  return Effect.runPromise(ownHome(home, "matter-quark")).then(() => undefined, problemOf);
};

// A home named another way than the disk spells it, as Windows takes
// `C:\Users\alex` for `C:\Users\Alex`: a link stands for that second name
// on every system, since resolving either gives the disk's one.
test("a command's home and MATTER_HOME are one folder however each is spelled, and another folder is refused", async () => {
  const home = await tempFolder("own-home");
  const names = await tempFolder("own-home-names");
  const spelled = join(names, "home");
  await symlink(home, spelled, "junction");
  const other = join(names, "other");
  await mkdir(other);
  expect(await refusal(spelled, spelled)).toBeUndefined();
  expect(await refusal(spelled, home)).toBeUndefined();
  expect(await refusal(home, spelled)).toBeUndefined();
  expect(await refusal(spelled, other)).toMatchObject({ code: "KIT_HOME_MISMATCH" });
});
