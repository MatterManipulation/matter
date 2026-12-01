import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { afterEach, expect, test } from "vitest";
import { readManifest } from "../src/home/registry.ts";
import { navigated, started } from "../src/renderer/window-area.ts";
import { planOpen } from "../src/renderer/window-requests.ts";
import { parseManifest } from "../src/sdk/build/manifest.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { cardsManifest, defineViews, viewsManifest, viewsOf } from "../src/sdk/views.ts";
import { KIT_COMMAND } from "./host-fixture.ts";
import { quarkWindow, reached } from "./window-fixture.ts";

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("a view's params schema becomes the parameter shape agents see", () => {
  const views = defineViews({
    page: {
      title: "Page",
      params: Schema.Struct({
        slug: Schema.String,
        inputs: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
        // The view takes it left out, so agents may leave it out too.
        limit: Schema.Finite.pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
      }),
    },
  });
  expect(viewsManifest(views)).toEqual({
    page: {
      title: "Page",
      params: {
        type: "object",
        properties: {
          slug: { type: "string" },
          inputs: {
            type: "object",
            additionalProperties: { type: "string" },
          },
          limit: { type: "number" },
        },
        required: ["slug"],
        additionalProperties: false,
      },
    },
  });
  expect(() => defineViews({ Page: { title: "Page", params: Schema.Struct({}) } })).toThrow();
  expect(() =>
    viewsManifest({ page: { title: "Page", params: Schema.String as never } }),
  ).toThrow();
});

test("a card is a view of ui/views.ts the window never shows: the manifest lists it apart", () => {
  const point = Schema.Struct({ day: Schema.String, builds: Schema.Finite });
  const views = defineViews({
    list: { title: "Builds", params: Schema.Struct({}) },
    chart: {
      title: "Build chart",
      card: {
        input: Schema.Struct({ days: Schema.Finite }),
        result: Schema.Struct({ points: Schema.Array(point) }),
      },
    },
    proposal: {
      title: "Proposed command",
      card: {
        input: Schema.Struct({ command: Schema.String }),
        result: Schema.Struct({}),
        running: true,
      },
    },
  });
  expect(Object.keys(viewsManifest(views) ?? {})).toEqual(["list"]);
  // One drawn while its call runs says so.
  expect(cardsManifest(views)).toEqual({
    chart: { title: "Build chart" },
    proposal: { title: "Proposed command", running: true },
  });
  // Only cards: no place in a window at all.
  expect(viewsManifest({ chart: views.chart })).toBeUndefined();
  expect(cardsManifest({ list: views.list })).toBeUndefined();
});

test("a built package's window means its places: one with none is refused, and viewsOf invents none", () => {
  const built = {
    id: "greeter",
    title: "Greeter",
    version: "1",
    kit: KIT,
    description: "Greets.",
    icon: "icon.svg",
    operations: [],
    renderer: "matter/ui.js",
    window: { width: 400, height: 300 },
  };
  expect(() => parseManifest(built)).toThrow(
    "A window opens at its first view, and it has none: define its places in ui/views.ts",
  );
  const views = {
    main: {
      title: "Greeter",
      params: { type: "object", properties: {}, additionalProperties: false },
    },
  };
  expect(parseManifest({ ...built, views }).views).toEqual(views);
  // Search opens it at its first place, with no params.
  const needing = {
    entry: {
      title: "Entry",
      params: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
    ...views,
  };
  expect(() => parseManifest({ ...built, views: needing })).toThrow(
    "A new window opens at the first view, entry, with no params; make its params optional",
  );
  expect(viewsOf({})).toEqual({});
});

async function source() {
  // Under the checkout, so packages resolve as they do for a quark in quarks/.
  const root = resolve("artifacts", `views-test-${randomUUID()}`);
  roots.push(root);
  const directory = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), directory, { recursive: true });
  return { root, directory };
}

test("a window with no place in ui/views.ts is refused, with the lines to add", async () => {
  const { root, directory } = await source();
  await rm(join(directory, "ui", "views.ts"));
  await writeFile(
    join(directory, "ui", "index.tsx"),
    `import { defineUi } from "@matter/sdk/window";
export default defineUi({});
`,
  );
  await expect(
    Effect.runPromise(buildQuarkPackage({ directory, output: join(root, "out") })),
  ).rejects.toThrow(
    'quark.json opens a window, and no ui/views.ts defines a place for it: export const views = defineViews({ main: { title: "Greeter"',
  );
});

test("the build reads the views from ui/views.ts alone, and never runs the UI", async () => {
  const { root, directory } = await source();
  const viewsFile = join(directory, "ui", "views.ts");
  await writeFile(
    viewsFile,
    `import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
export const views = defineViews({
  greeting: {
    title: "Greeting",
    params: Schema.Struct({ name: Schema.optionalKey(Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(1000))) }),
  },
  sent: { title: "Sent", card: { input: Schema.Struct({ name: Schema.String }), result: Schema.Struct({ name: Schema.String }) } },
});
`,
  );
  await writeFile(
    join(directory, "src", "index.ts"),
    `
import { defineService } from "@matter/sdk";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { views } from "../ui/views.js";
const Send = defineService("send", { send: {
  input: { name: Schema.String }, output: Schema.Struct({ name: Schema.String }),
  tool: { title: "Send", description: "Sends a name.", card: views.sent },
} });
export default defineQuark({ services: [Send], start: Effect.succeed([
  implement(Send, { send: ({ name }) => Effect.succeed({ name }) }),
]) });
`,
  );
  // A UI whose top level needs a browser builds: only the views run in Node.
  await writeFile(
    join(directory, "ui", "index.tsx"),
    `import { defineUi, type PlaceProps } from "@matter/sdk/window";
import { views } from "./views.js";
const width = window.innerWidth;
function Greeting({ params }: PlaceProps<typeof views, "greeting">) {
  return <p>Hello, {params.name ?? "world"}, at {width}</p>;
}
export default defineUi({ views, components: { greeting: Greeting, sent: () => null } });
`,
  );
  const output = join(root, "viewed");
  await run(process.execPath, [KIT_COMMAND, "build", directory, "--out", output]);
  const viewed = await Effect.runPromise(readManifest(output));
  expect(viewed.operations[0]?.card).toBe("sent");
  expect(viewed.cards).toEqual({ sent: { title: "Sent" } });
  expect(viewed.views).toEqual({
    greeting: {
      title: "Greeting",
      params: {
        type: "object",
        properties: { name: { type: "string", minLength: 1, maxLength: 1000 } },
        additionalProperties: false,
      },
    },
  });
});

test.each([
  ["UI imports", 'import "react";\nexport const views = {};\n', "ui/views.ts imports react"],
  ["a missing views export", "export const other = {};\n", "ui/views.ts must export views"],
])("the view declaration reader refuses %s", async (_name, code, refusal) => {
  const { root, directory } = await source();
  // Only the view reader can refuse this source: there is no backend to load
  // it, and its UI takes no views.
  await rm(join(directory, "src", "index.ts"));
  await writeFile(join(directory, "ui", "views.ts"), code);
  await writeFile(
    join(directory, "ui", "index.tsx"),
    `import { defineUi } from "@matter/sdk/window";
export default defineUi({});
`,
  );
  // Which rule refused it, whatever else its message goes on to say.
  await expect(
    Effect.runPromise(buildQuarkPackage({ directory, output: join(root, "out") })),
  ).rejects.toThrow(refusal);
});

test("a view with one window keeps saying so once built, and Matter's open goes to that window", async () => {
  const { root, directory } = await source();
  await writeFile(
    join(directory, "ui", "views.ts"),
    `import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
export const views = defineViews({
  terminals: { title: "Terminals", params: Schema.Struct({ terminal: Schema.optionalKey(Schema.String) }), oneWindow: true },
});
`,
  );
  await writeFile(
    join(directory, "ui", "index.tsx"),
    `import { defineUi } from "@matter/sdk/window";
import { views } from "./views.js";
export default defineUi({ views, components: { terminals: () => null } });
`,
  );
  const output = join(root, "one");
  await Effect.runPromise(buildQuarkPackage({ directory, output }));
  const manifest = await Effect.runPromise(readManifest(output));
  expect(manifest.views?.terminals?.oneWindow).toBe(true);
  const quark = { manifest, installation: "i1", status: "ready" } as unknown as QuarkDescriptor;
  const id = manifest.id;
  const atOne = navigated(started([quarkWindow(id)]), `quark:${id}`, {
    view: "terminals",
    params: { terminal: "t1" },
  });
  const two = { view: "terminals", params: { terminal: "t2" } };
  expect(
    planOpen(
      atOne,
      { action: "open", quark: id, ...two },
      { layout: "tiles", quarks: reached([quark]) },
    ),
  ).toMatchObject({ ok: true, id: `quark:${id}`, place: two });
});

test("views need a window", async () => {
  const { root, directory } = await source();
  const manifest = join(directory, "quark.json");
  const { window: _window, ...windowless } = JSON.parse(await readFile(manifest, "utf8"));
  await writeFile(
    manifest,
    JSON.stringify({ ...windowless, settingsPages: [{ id: "main", title: "Main" }] }),
  );
  await writeFile(
    join(directory, "ui", "index.tsx"),
    `import { defineUi } from "@matter/sdk/window";
export default defineUi({ settingsPages: { main: () => <p>Settings</p> } });
`,
  );
  await writeFile(
    join(directory, "ui", "views.ts"),
    `import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
export const views = defineViews({ list: { title: "List", params: Schema.Struct({}) } });
`,
  );
  await expect(
    Effect.runPromise(buildQuarkPackage({ directory, output: join(root, "out") })),
  ).rejects.toThrow("quark.json has no window");
});

test("a UI may draw only settings, with no window", async () => {
  const { root, directory } = await source();
  await rm(join(directory, "ui", "views.ts"));
  const manifest = join(directory, "quark.json");
  const { window: _window, ...windowless } = JSON.parse(await readFile(manifest, "utf8"));
  await writeFile(
    manifest,
    JSON.stringify({ ...windowless, settingsPages: [{ id: "main", title: "Main" }] }),
  );
  await writeFile(
    join(directory, "ui", "index.tsx"),
    `import { defineUi } from "@matter/sdk/window";
export default defineUi({ settingsPages: { main: () => <p>Settings</p> } });
`,
  );
  const { manifest: settingsOnly } = await Effect.runPromise(
    buildQuarkPackage({
      directory,
      output: join(root, "out"),
    }),
  );
  expect(settingsOnly.renderer).toBeDefined();
  expect(settingsOnly.window).toBeUndefined();
});
