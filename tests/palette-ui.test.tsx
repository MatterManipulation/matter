import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, test } from "vitest";
import { publishedPaletteAtom } from "../src/renderer/palette/published.ts";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import type { PaletteChange, PaletteIndex } from "../src/sdk/palette.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { HERE } from "./window-fixture.ts";

test("a quark's index removed before an older snapshot answers stays removed", async () => {
  let answer: (all: PaletteIndex[]) => void = () => {};
  let push: (change: PaletteChange) => void = () => {};
  const index = (quark: string): PaletteIndex => ({
    quark,
    installation: `inst-${quark}`,
    revision: "r",
    generation: 1,
    entries: [],
  });
  const bridge = desktopBridge({
    palette: {
      snapshot: () => new Promise((resolve) => (answer = resolve)),
      subscribe: (listener) => {
        push = listener;
        return () => {};
      },
      run: async () => ({ ok: true }),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const stop = registry.mount(publishedPaletteAtom(HERE));
  push({ quark: "code", gone: true });
  push(index("notes"));
  answer([index("code"), index("board")]);
  // The answer reaches the atom a turn of the event loop later.
  await new Promise((resolve) => setImmediate(resolve));
  expect(
    registry
      .get(publishedPaletteAtom(HERE))
      .map((each) => each.quark)
      .sort(),
  ).toEqual(["board", "notes"]);
  stop();
});
