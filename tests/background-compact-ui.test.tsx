// @vitest-environment jsdom
// A background is told whether Matter's page is compact (one window under
// one row, `isCompact`), the frame's own answer, which a quark couldn't work
// out from the stage's size and the title row without copying Matter's rule.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { BackgroundLayer } from "../src/renderer/backgrounds.tsx";
import type { BackgroundProps } from "../src/sdk/backgrounds.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sky: QuarkDescriptor = {
  manifest: {
    id: "sky",
    title: "Sky",
    version: "0.1.0",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "A sky behind the windows.",
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    operations: [],
    backgrounds: [{ name: "night", title: "Night" }],
  },
  installation: "sky",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "matter" },
  rendererUrl: "app://matter/quarks/sky/ui.js",
};

test("a background hears whether the page is compact, as the frame decides it", async () => {
  const heard: boolean[] = [];
  const Draw = ({ compact }: BackgroundProps) => {
    heard.push(compact);
    return null;
  };
  const ref = { quark: "sky", name: "night" };
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = (compact: boolean) =>
    act(async () =>
      root.render(
        <BackgroundLayer
          background={{
            kind: "drawn",
            copies: [
              {
                choice: { ref, key: "sky/night", title: "Night", label: "Night", quark: sky },
                Draw,
              },
            ],
          }}
          palette={{} as never}
          viewport={{ width: 360, height: 780 }}
          titleRow={{ left: 0, right: 360 }}
          compact={compact}
          covered={false}
        />,
      ),
    );
  await draw(true);
  await draw(false);
  expect(heard).toEqual([true, false]);
  await act(async () => root.unmount());
});
