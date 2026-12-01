// @vitest-environment jsdom
// The code a window draws within one installation is its ready code, an
// update or a rebuild in place included, even in a window that reads
// everywhere: the code it drew before is kept only across a change of
// installation at the same source (tests/spans-window-ui.test.tsx). Matter's
// page passes through loading as it rebuilds, so this is seen here alone.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { QuarkWindowView } from "../src/renderer/QuarkWindowView.tsx";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import { windowPort } from "../src/renderer/window-port.ts";
import type { QuarkClient, QuarkDescriptor } from "../src/sdk/contracts.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { oneScreen } from "./one-screen.ts";
import { AT_COMMIT } from "./spans-fixture.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ignore = () => {};
const port = windowPort(desktopBridge(), "board", 1, () => {});

/** A copy of Board's code that says which it is. */
const code = (copy: string) => ({
  default: oneScreen({ View: () => <output>{copy}</output> }),
});
/** `quark`'s code `module`, loaded and bound. */
const ready = (quark: QuarkDescriptor, module: ReturnType<typeof code>): Runtime => ({
  phase: "ready",
  run: 1,
  ui: { url: quark.rendererUrl ?? "", module, port },
});
const board = (installation: string): QuarkDescriptor => ({
  manifest: {
    id: "board",
    title: "Board",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "A board for tests.",
    window: { width: 600, height: 400 },
    operations: [],
  },
  installation,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: AT_COMMIT,
  rendererUrl: `/quarks/board/${installation}/ui.js`,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const draw = (quark: QuarkDescriptor, runtime: Runtime, readsEverywhere: boolean) =>
  act(async () =>
    root.render(
      <QuarkWindowView
        id="quark:board"
        quark={quark}
        runtime={runtime}
        client={{} as QuarkClient}
        location={null}
        navigate={ignore}
        open={ignore}
        peers={{
          owner: {
            on: `here/${quark.installation}`,
            computer: "here",
            name: "",
            icon: "desktop",
            installation: quark.installation,
            here: true,
          },
          all: [],
          unreached: [],
          opensEmpty: () => true,
          reading: () => ignore,
          say: ignore,
        }}
        readsEverywhere={readsEverywhere}
        close={ignore}
        name={ignore}
        drawn={() => ignore}
        onViewFailure={ignore}
        onAskToFix={ignore}
        onStartAgain={ignore}
      />,
    ),
  );
const shown = () => container.querySelector("output")?.textContent;

test("a window that reads everywhere draws its installation's new code as it is rebuilt in place", async () => {
  const mac = board("board-mac");
  const rebuilt = { ...mac, revision: "r2", rendererUrl: `${mac.rendererUrl}?revision=r2` };
  await draw(mac, ready(mac, code("first")), true);
  expect(shown()).toBe("first");
  await draw(rebuilt, ready(rebuilt, code("rebuilt")), true);
  expect(shown()).toBe("rebuilt");
});
