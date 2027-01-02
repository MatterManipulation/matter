import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { MOTION_VARIABLES, TYPE_AND_SHAPE_VARIABLES } from "../src/sdk/appearance.ts";

// The list quarks may style with and the stylesheet that sets the values are
// two copies of one set of names: this holds them together.
const tokens = readFileSync(new URL("../src/renderer/styles/tokens.css", import.meta.url), "utf8");
/** The variables the rule for `selector` in Sizes sets. */
const sizesAt = (selector: string) => {
  const sizes = tokens.slice(tokens.indexOf("── Sizes ──"), tokens.indexOf("── Motion ──"));
  const rule = sizes.slice(sizes.indexOf(`${selector} {`)).split("}")[0] ?? "";
  return rule.match(/--matter-[a-z-]+(?=\s*:)/g);
};

test("every size quarks may use has a value at the desk and one in the hand", () => {
  const sizes = TYPE_AND_SHAPE_VARIABLES.filter((name) => !/-(?:font|radius)/.test(name));
  expect(sizesAt(":root")).toEqual(sizes);
  expect(sizesAt(":root[data-hand]")).toEqual(sizes);
});

test("the motion variables quarks may use are the ones Matter's stylesheet sets", () => {
  const set = new Set(tokens.match(/--matter-(?:motion|ease)-[a-z-]+(?=\s*:)/g));
  expect([...set].sort()).toEqual([...MOTION_VARIABLES].sort());
});
