// @vitest-environment jsdom
// A package built once and kept (tests/fixtures/frozen-package): while its
// `runtime` is this Matter's, Matter must run it as it is. It exercises a
// confirming tool, live window state, skills, and an operation that answers
// Matter's offered engines (`Agents.engines`) through its own output schema
// (`AgentEngine`, `fork`). It guards what it exercises, not every way an old
// package can fall short: a change it shows broken while the runtime stayed
// the same bumps PACKAGE_EPOCH.
import { cp, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, onTestFinished, test } from "vitest";
import { packageRuntime as resolvedRuntime } from "../scripts/package-runtime.ts";
import { ENGINE_CHOICES } from "../src/agent/engines.ts";
import { PACKAGE_EPOCH, packageRuntime } from "../src/installer/package-runtime.ts";
import { sessionSkills } from "../src/quark-host/quark-tools.ts";
import {
  type LoadQuark,
  QuarkContribution,
  QuarkLoader,
  type Runtime,
} from "../src/renderer/quark-runtime.tsx";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import type { QuarkClient } from "../src/sdk/contracts.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { marked as markedFor } from "../src/server/rebuilds.ts";
import { bridgeForHost } from "./bridge-fixture.ts";
import { testTools } from "./endpoint-on.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { buildEnvironment, testHost, toolValue } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { tempFolder } from "./temp-folder.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FIXTURE = resolve("tests/fixtures/frozen-package");
const PACKAGE = join(FIXTURE, "package");
const SOURCE = join(FIXTURE, "source");

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The frozen package installed in a home of its own, from its source folder. */
async function installed(oldSdk = false) {
  const home = await tempFolder("frozen");
  let source = PACKAGE;
  if (oldSdk) {
    source = join(home, "old-sdk");
    await cp(PACKAGE, source, { recursive: true });
    // Preserve the old SDK's actual manifest; incompatible code must never load.
    await cp(join(FIXTURE, "old-sdk-quark.json"), join(source, "quark.json"));
  }
  await installQuark(home, source, { source: { kind: "folder", path: SOURCE } });
  return home;
}

const client: QuarkClient = {
  openSettings() {},
  pickDirectory: async () => null,
  pickFile: async () => null,
  pickSaveFile: async () => null,
  pathOf: () => null,
  placeFile: async () => "/dropped",
  fileUrl: (path) => path,
  openPath: async () => {},
  showInFolder: async () => {},
  openExternal: async () => {},
  handToDraft: async () => {},
};

test("the frozen package was built for this checkout's runtime", async () => {
  const { runtime } = JSON.parse(await readFile(join(PACKAGE, "quark.json"), "utf8"));
  // The runtime changed: build it again with `pnpm frozen-package` (after
  // `pnpm build`) and commit what it writes, in the same commit.
  expect(runtime).toBe(`${PACKAGE_EPOCH} ${await resolvedRuntime(process.cwd())}`);
});

test("Matter runs the frozen package as it is: a tool asking the person, live state in its window, offered engines, its plugin and its skill", async () => {
  const home = await installed();
  const asked: string[] = [];
  const host = testHost(await loadInstalledQuarks(home), home, {
    confirmations: (_quark, input) => {
      asked.push(input.title);
      return { waiting: true, outcome: Promise.resolve({ decision: "confirmed" }) };
    },
    agents: async (_quark, request) => {
      if (request.op === "engines") return ENGINE_CHOICES;
      throw new Error(`Unexpected agent request: ${request.op}`);
    },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  await expect.poll(() => host.state.quarks[0]?.status).toBe("ready");

  // Its window, as Matter's renderer loads and draws it, bound to the quark.
  const descriptor = host.state.quarks[0];
  if (!descriptor) throw new Error("Nothing installed");
  const shown = { ...descriptor, rendererUrl: pathToFileURL(join(PACKAGE, "matter/ui.js")).href };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  let runtime: Runtime | null = null;
  // One bridge, loader and listener, as Matter's window keeps them: a new
  // one loads the UI again.
  const bridge = bridgeForHost(host);
  const loadQuark: LoadQuark = (url) => import(/* @vite-ignore */ url);
  const onRuntime = (_id: string, next: Runtime | null) => {
    runtime = next;
  };
  const draw = () =>
    root.render(
      <>
        <QuarkLoader
          descriptor={shown}
          bridge={bridge}
          loadQuark={loadQuark}
          onRuntime={onRuntime}
        />
        {runtime && (
          <QuarkContribution
            descriptor={shown}
            runtime={runtime}
            client={client}
            mode="view"
            window="frozen-1"
            onRenderError={() => {}}
            onReload={() => {}}
            onShown={() => {}}
            away={false}
          />
        )}
      </>,
    );
  await act(async () => draw());
  await expect
    .poll(async () => {
      await act(async () => draw());
      return container.textContent;
    })
    .toContain("No notes");

  // Its tool, as an agent calls it: the person is asked, and the window follows.
  expect(await toolValue(host, "matter_frozen_add", { text: "First" })).toEqual({
    notes: ["First"],
  });
  expect(asked).toEqual(['Add "First"?']);
  await expect
    .poll(async () => {
      await act(async () => draw());
      return container.textContent;
    })
    .toContain("First");

  // Its engines operation, as an installed quark answers Matter's offered
  // engines through the schema its package bundled: a failure while `runtime`
  // stayed the same means old packages can't answer today's engines and need a
  // PACKAGE_EPOCH bump.
  const offered = await host
    .call("frozen", { service: "frozen.notes", member: "engines" })
    .catch((error: unknown) => {
      throw new Error(
        `The frozen package refused today's offered engines: bump PACKAGE_EPOCH in src/installer/package-runtime.ts and rebuild with \`pnpm build && pnpm frozen-package\`: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    });
  expect(offered).toEqual(
    ENGINE_CHOICES.map(({ id, name, fork, asksEveryTime }) => ({ id, name, fork, asksEveryTime })),
  );

  // Its skills, as Matter's own agents load them: its package a plugin of them.
  const [skills] = sessionSkills(host.state.quarks);
  if (!skills) throw new Error("No skills folder");
  const plugin = JSON.parse(
    await readFile(join(dirname(skills), QUARK_PACKAGE.claudePlugin), "utf8"),
  );
  expect(plugin).toMatchObject({ name: "matter-frozen" });

  // Its skill, as an agent outside Matter reads it.
  const tools = testTools(home, { host });
  onTestFinished(() => tools.dispose());
  const skill = await tools.call(MATTER_TOOLS.skill, { quark: "frozen", skill: "frozen-notes" });
  expect(JSON.stringify(skill)).toContain("Add a note with Frozen's `add` tool");
});

test("an old SDK package is refused before loading and rebuilt from its Effect source", async () => {
  const home = await installed(true);
  // Tests run as a Matter whose runtime the package wasn't built for.
  const [frozen] = await loadInstalledQuarks(home);
  if (!frozen) throw new Error("Nothing installed");
  expect(frozen.manifest.runtime).not.toBe(packageRuntime());
  const marked = markedFor([frozen], packageRuntime(), new Map());
  expect(marked[0]?.rebuild).toEqual({});
  const refused = testHost(marked, home);
  cleanups.push(() => refused.dispose());
  await refused.start();
  expect(refused.state.quarks[0]?.status).not.toBe("ready");
  expect(refused.state.quarks[0]?.rebuild).toBeDefined();
  await refused.dispose();
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.leave());
  expect((await installer.rebuild(frozen)).runtime).toBe(packageRuntime());
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanups.push(() => host.dispose());
  await host.start();
  await expect.poll(() => host.state.quarks[0]?.status).toBe("ready");
});
