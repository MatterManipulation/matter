import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { MOTION_VARIABLES } from "../src/sdk/appearance.ts";

// The list quarks may style with and the stylesheet that sets the values are
// two copies of one set of names: this holds them together.
test("the motion variables quarks may use are the ones Matter's stylesheet sets", () => {
  const tokens = readFileSync(
    new URL("../src/renderer/styles/tokens.css", import.meta.url),
    "utf8",
  );
  const set = new Set(tokens.match(/--matter-(?:motion|ease)-[a-z-]+(?=\s*:)/g));
  expect([...set].sort()).toEqual([...MOTION_VARIABLES].sort());
});
