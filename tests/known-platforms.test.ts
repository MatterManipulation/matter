import { expect, test } from "vitest";
import {
  knownPlatforms,
  platformRefusal,
  platformsLabel,
  runsOn,
} from "../src/sdk/quark-platforms.ts";

test("a listing naming only systems this Matter doesn't know says so, and runs nowhere here", () => {
  const known = knownPlatforms(["freebsd", "haiku"]);
  expect(known).toEqual([]);
  expect(runsOn(known, "linux")).toBe(false);
  expect(platformsLabel(known)).toBe("Other systems only");
  expect(platformRefusal("Draw", known, "darwin")).toBe(
    "Draw runs only on systems this Matter doesn't know",
  );
  expect(knownPlatforms(["linux", "freebsd"])).toEqual(["linux"]);
});
