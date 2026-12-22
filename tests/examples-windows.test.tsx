// @vitest-environment jsdom
// Every example and the starter, built as Matter builds an installed quark,
// load as Matter's page loads a quark's UI (`QuarkLoader`, whose check writes
// to the quark's log when the UI doesn't fit its manifest), and a window of
// one opens at its first place with no params, as search opens it. The
// workshop's tests build and run the same folders in Node, where no page
// loads a UI.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, expect, test } from "vitest";
import { QuarkLoader, type Runtime } from "../src/renderer/quark-runtime.tsx";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import type { QuarkClient, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import { testWindowPort } from "../src/testing/window-port.ts";
import { Desk } from "../templates/examples/agents/src/service.ts";
import { notesService } from "../templates/examples/gluons/src/service.ts";
import { Documents } from "../templates/examples/palette/src/service.ts";
import { Keyed } from "../templates/examples/settings/src/service.ts";
import { Counter } from "../templates/examples/shortcuts/src/service.ts";
import { readingService } from "../templates/examples/views/src/service.ts";
import { Watch } from "../templates/examples/watch/src/service.ts";
import { List } from "../templates/quark/src/service.ts";
import { EXAMPLES } from "./workshop-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Where each of the workshop's examples comes from in this checkout. */
const sourceOf = (name: string) =>
  name === "starter"
    ? "templates/quark"
    : name === "appearance" || name === "skills"
      ? `quarks/${name}`
      : `templates/examples/${name}`;

/** The examples Matter's page loads a UI of. */
const WITH_UI = EXAMPLES.filter((name) => existsSync(resolve(sourceOf(name), "ui", "index.tsx")));

type Port = ReturnType<typeof testWindowPort>;
const AT = "2026-01-01T00:00:00.000Z";
/** What each example's window reads, given through its port, and words its
 * first place then shows of its own. A window that has no window says none. */
const SHOWN: Record<string, { readonly give: (run: Port) => void; readonly shows: string }> = {
  starter: {
    give: (run) =>
      run.set(List.state, {
        items: [{ id: "one", title: "Water the plants", done: false, at: AT }],
      }),
    shows: "Water the plants",
  },
  // Opened, it draws its agent's conversation, which says outside Matter
  // that its controls need Matter (a window test has no conversation host).
  agents: {
    give: (run) => run.on(Desk.open, () => undefined),
    shows: "Matter's agent controls are unavailable",
  },
  gluons: {
    give: (run) =>
      run.set(notesService.state, {
        notes: [{ id: "n1", title: "Groceries", text: "Milk", at: AT }],
      }),
    shows: "Groceries",
  },
  palette: { give: (run) => run.set(Documents.state, { archived: false }), shows: "Welcome" },
  settings: { give: (run) => run.set(Keyed.state, { hasKey: true }), shows: "Call the service" },
  shortcuts: { give: (run) => run.set(Counter.value, 7), shows: "Add one" },
  views: {
    give: (run) =>
      run.set(readingService.state, { entries: [{ id: "e1", title: "Dune", note: "Spice" }] }),
    shows: "Dune",
  },
  watch: {
    give: (run) => run.set(Watch.state, { checks: [{ at: AT, ok: true, note: "Answering" }] }),
    shows: "Answering",
  },
};

const folders: string[] = [];
/** Each example with a UI, by its name: its package, built once for every test. */
const built = new Map<string, { output: string; manifest: QuarkDescriptor["manifest"] }>();

beforeAll(async () => {
  // Inside Matter's checkout, so the page's shared modules are the ones its
  // tests load, one copy each, as Matter's import map serves them.
  await mkdir(resolve("artifacts"), { recursive: true });
  const root = await mkdtemp(join(resolve("artifacts"), "examples-windows-"));
  folders.push(root);
  const named: [string, string, string][] = [];
  for (const name of WITH_UI) {
    const directory = join(root, name, "source");
    await cp(resolve(sourceOf(name)), directory, { recursive: true });
    named.push([name, directory, join(root, name, "package")]);
  }
  // Built in a process of their own, as a page never builds: esbuild refuses
  // jsdom's realm, whose bytes aren't Node's.
  await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const Effect = await import("effect/Effect");
      const { linkKit } = await import(${JSON.stringify(resolve("src/sdk/build/links.ts"))});
      const { buildQuarkPackage } = await import(${JSON.stringify(resolve("src/sdk/build/quark-build.ts"))});
      const [kit, ...pairs] = process.argv.slice(1);
      for (let at = 0; at < pairs.length; at += 2) {
        await Effect.runPromise(linkKit(pairs[at], kit));
        await Effect.runPromise(buildQuarkPackage({ directory: pairs[at], output: pairs[at + 1], typeCheck: false }));
      }`,
      resolve("node_modules"),
      ...named.flatMap(([, directory, output]) => [directory, output]),
    ],
    { cwd: resolve("."), maxBuffer: 16 * 1024 * 1024 },
  );
  for (const [name, , output] of named)
    built.set(name, {
      output,
      manifest: JSON.parse(await readFile(join(output, "quark.json"), "utf8")),
    });
}, 600_000);

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

let root: Root | undefined;
const draw = async (element: React.ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(element));
  return container;
};
const unmount = async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
};

/** What Matter's page makes of the quark's UI as it loads it, and what it
 * wrote to the quark's log. */
async function load(name: string) {
  const { output, manifest } = built.get(name) ?? {};
  if (!output || !manifest) throw new Error(`${name} wasn't built`);
  const rendererUrl = pathToFileURL(join(output, QUARK_PACKAGE.renderer)).href;
  const descriptor = {
    manifest,
    installation: name,
    revision: "r1",
    enabled: true,
    status: "installed",
    run: "none",
    source: { kind: "folder", path: output },
    rendererUrl,
  } as unknown as QuarkDescriptor;
  const logged: string[] = [];
  let runtime: Runtime | null = null;
  await draw(
    <QuarkLoader
      descriptor={descriptor}
      bridge={
        {
          quarkLogs: { write: async (_quark: string, line: string) => void logged.push(line) },
        } as never
      }
      loadQuark={async (url) => (await import(/* @vite-ignore */ url)) as unknown as QuarkUiModule}
      onRuntime={(_installation, now) => {
        runtime = now;
      }}
    />,
  );
  await expect
    .poll(() => (runtime as Runtime | null)?.phase, { timeout: 30_000 })
    .not.toBe("loading");
  // Taken before the loader goes, which ends what it loaded.
  const loaded = runtime as Runtime | null;
  await unmount();
  return { runtime: loaded, logged, manifest };
}

test("the examples with a UI are the starter's and nine others", () => {
  expect(WITH_UI).toContain("starter");
  expect(WITH_UI).toHaveLength(10);
});

test.each(WITH_UI)(
  "%s's UI loads as Matter's page loads it, and its window opens at its first place with no params",
  async (name) => {
    const { runtime, logged, manifest } = await load(name);
    expect(logged).toEqual([]);
    expect(runtime?.phase).toBe("unavailable");
    if (runtime?.phase !== "unavailable" || !manifest.window) return;
    const View = runtime.ui.module.default.View;
    if (!View) throw new Error(`${name} has a window and no view`);
    // A window at its first place with no params, as search opens one: the
    // load above holds that place's params optional (`defineUi` refuses a
    // first place that needs one).
    const [first] = Object.keys(manifest.views ?? {});
    const shown = SHOWN[name];
    if (!shown) throw new Error(`${name} has a window this test gives nothing to`);
    const run = testWindowPort();
    shown.give(run);
    const window = run.window(
      <Suspense fallback={null}>
        <View client={{} as QuarkClient} />
      </Suspense>,
      { at: { view: first as string, params: {} }, quark: { id: manifest.id, installation: name } },
    );
    const opened = await draw(window.element);
    // Its own content, drawn from what it read: never a blank page.
    expect(opened.textContent).toContain(shown.shows);
    expect(opened.textContent).not.toContain("can no longer be opened");
    await unmount();
  },
);
