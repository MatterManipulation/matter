import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { afterEach, expect, test } from "vitest";
import { readManifest } from "../src/home/registry.ts";
import { parseManifest } from "../src/sdk/build/manifest.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { cardsManifest, defineViews, viewsManifest, viewsOf } from "../src/sdk/views.ts";
import { KIT_COMMAND } from "./host-fixture.ts";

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
