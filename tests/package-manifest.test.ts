import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { readManifest } from "../src/home/registry.ts";
import { parseManifest } from "../src/sdk/build/manifest.ts";
import { completeManifest, QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import {
  parseSourceManifest,
  partsProblems,
  QUARK_FILE,
  SourceProblems,
} from "../src/sdk/build/source-manifest.ts";
import { problemText } from "../src/sdk/errors.ts";
import { declaredKit, KIT } from "../src/sdk/kit-version.ts";
import { MATTER_TOOL_NAMES, RESERVED_QUARK_IDS } from "../src/sdk/matter-names.ts";
import { quarkIdProblem } from "../src/sdk/quark-id-rules.ts";
import { tempFolder } from "./temp-folder.ts";

/** A source quark.json: what a person writes. */
const written = (fields: Record<string, unknown> = {}) => ({
  id: "sample",
  title: "Sample",
  version: "1.0.0",
  kit: KIT,
  description: "What sample does",
  window: { width: 600, height: 400 },
  ...fields,
});

/** What the build reads from a window's ui/views.ts: one place. */
const MAIN = {
  views: {
    main: {
      title: "Main",
      params: { type: "object", properties: {}, additionalProperties: false },
    },
  },
};

/** A built package with a backend bundle and a renderer, and nothing else. */
async function built() {
  const root = await tempFolder("manifest");
  const facet = join(root, "facet.ts");
  await writeFile(
    facet,
    `import { defineQuark } from "@matter/sdk/backend";
export default defineQuark({ start() { return {}; } });`,
  );
  const directory = join(root, "package");
  await build({
    entryPoints: [facet],
    outfile: join(directory, QUARK_PACKAGE.backend.entry),
    bundle: true,
    platform: "node",
    format: "esm",
    nodePaths: [`${process.cwd()}/node_modules`],
  });
  await writeFile(join(directory, QUARK_PACKAGE.renderer), "export default {};");
  return directory;
}

test("a source quark.json holds only what a person writes", async () => {
  for (const path of ["templates/quark/quark.json", "tests/fixtures/greeter/quark.json"]) {
    const raw = JSON.parse(await readFile(path, "utf8"));
    expect(() => parseSourceManifest(raw)).not.toThrow();
  }
  for (const field of ["backend", "renderer", "styles", "operations", "exports", "dependencies"])
    expect(() => parseSourceManifest(written({ [field]: [] }))).toThrow(field);
  expect(() => parseSourceManifest(written({ icon: "glyph.svg" }))).toThrow("icon");
  expect(() => parseSourceManifest(written({ notes: "anything" }))).toThrow();
  // A page's ID keys records too.
  expect(() =>
    parseSourceManifest(written({ settingsPages: [{ id: "constructor", title: "Odd" }] })),
  ).toThrow("constructor");
  // What the build would refuse of its fields, the source refuses too, all at once.
  const twice = [
    { id: "one", title: "One" },
    { id: "one", title: "Again" },
  ];
  for (const field of ["settingsPages", "permissions"])
    expect(() => parseSourceManifest(written({ [field]: twice }))).toThrow(SourceProblems);
  // Every problem at once: a field the build derives, a wrong ID and a field it doesn't know.
  expect(() => parseSourceManifest(written({ backend: {}, notes: "x", id: "window" }))).toThrow(
    /backend[\s\S]*window[\s\S]*notes/,
  );
});

test("a wrong quark.json reads as the one thing to change, in an author's words", () => {
  const problems = (fields: Record<string, unknown>, raw: object = written(fields)) => {
    try {
      parseSourceManifest(raw);
      return [];
    } catch (error) {
      if (!(error instanceof SourceProblems)) throw error;
      return error.problems;
    }
  };
  const { title: _, ...untitled } = written();
  expect(problems({}, untitled)).toEqual(["title: is missing"]);
  const { kit: _kit, ...unkitted } = written();
  expect(problems({}, unkitted)).toEqual([`kit: is missing. Add "kit": "${KIT}"`]);
  expect(problems({ permisions: [] })).toEqual(["permisions: isn't a known field"]);
  // Inside a settings page or a guide too, as in its window: a typo isn't dropped.
  expect(() =>
    parseSourceManifest(written({ settingsPages: [{ id: "keys", title: "Keys", titel: "Keys" }] })),
  ).toThrow("titel");
  expect(() =>
    parseSourceManifest(written({ guides: [{ title: "Start", body: "Begin.", bdy: "Begin." }] })),
  ).toThrow("bdy");
  // A secret is a key or a family's prefix: what is wrong with the one
  // written is all that is said, with nothing about the other.
  const words = { title: "Token", description: "The service's token." };
  for (const named of [{ key: "token" }, { prefix: "db:" }]) {
    expect(problems({ secrets: [{ ...named, title: "Token" }] })).toEqual([
      "secrets.0.description: is missing",
    ]);
    expect(problems({ secrets: [{ ...named, ...words, hint: "From its site" }] })).toEqual([
      "secrets.0.hint: isn't a known field",
    ]);
  }
  expect(problems({ secrets: [{ key: "", ...words }] })).toEqual([
    expect.stringMatching(/^secrets\.0\.key: [^;]+$/),
  ]);
  // Neither or both: one change that mends it, not both arms' at once.
  expect(problems({ secrets: [words] })).toEqual(["secrets.0.key: is missing"]);
  expect(problems({ secrets: [{ key: "token", prefix: "db:", ...words }] })).toEqual([
    "secrets.0.prefix: isn't a known field",
  ]);
});

test("a quark's ID keeps Matter's rule, and a refusal names the ID", () => {
  const refusal = (id: string) => {
    try {
      parseSourceManifest(written({ id }));
      return undefined;
    } catch (error) {
      return problemText(error);
    }
  };
  for (const id of ["a", "aws", "live-pages", "q2", "a".repeat(64)])
    expect(refusal(id), id).toBeUndefined();
  for (const id of ["Aws", "2fa", "pages-", "live--pages", "a.b", "-x", "", "a".repeat(65)])
    expect(refusal(id), id).toMatch(/^id: /);
  // Matter's own tools are matter_window_… and matter_quark_…: no quark's prefix may be theirs.
  // IDs key records: one an object inherits would read Object's own.
  for (const id of ["window", "quark", "sdk", "constructor"])
    expect(refusal(id), id).toMatch(/^id: /);
  // Windows can't name a folder for these.
  for (const id of ["con", "nul", "com1", "lpt9"]) expect(refusal(id), id).toMatch(/^id: /);
  expect(refusal("console")).toBeUndefined();
});

test("RESERVED_QUARK_IDS is a fixed list that covers every multi-word Matter tool, and Object.prototype names fail the ID rule itself", () => {
  expect(RESERVED_QUARK_IDS).toEqual([
    "matter",
    "core",
    "sdk",
    "ui",
    "testing",
    "window",
    "quark",
    "marketplace",
    "task",
    "secret",
    "schedule",
    "html",
    "subagent",
    "remote",
    "computer",
  ]);
  for (const id of RESERVED_QUARK_IDS) expect(quarkIdProblem(id), id).toBeDefined();
  expect(quarkIdProblem("constructor")).toMatch(/reserved name/);
  for (const name of MATTER_TOOL_NAMES) {
    expect(name.startsWith("matter_"), name).toBe(true);
    const [, word, ...rest] = name.split("_");
    if (rest.length > 0) expect(RESERVED_QUARK_IDS, name).toContain(word);
  }
  for (const id of [
    "appearance",
    "browser",
    "code",
    "deep-time",
    "devices",
    "draw",
    "jira",
    "pdf",
    "projects",
    "slides",
    "terminal",
  ])
    expect(quarkIdProblem(id), id).toBeUndefined();
});

test("a quark's title is one its messages to the agent can carry into the conversation", () => {
  expect(() => parseSourceManifest(written({ title: "T".repeat(256) }))).not.toThrow();
  expect(() => parseSourceManifest(written({ title: "T".repeat(257) }))).toThrow(/^title: /);
});

test("a package built before reads without what the kit no longer has: a window's title, a row's advanced, a page's description", () => {
  const manifest = parseManifest({
    id: "older",
    title: "Older",
    version: "1.0.0",
    kit: KIT,
    description: "Built before",
    renderer: "matter/ui.js",
    icon: "matter/icon.svg",
    operations: [],
    window: { title: "Short", width: 600, height: 400 },
    ...MAIN,
    settingsPages: [{ id: "keys", title: "Keys", description: "Where the keys go." }],
    settingRows: [
      { key: "compact", kind: "toggle", title: "Compact", help: "Fewer lines", advanced: true },
    ],
  });
  expect(manifest.window).toEqual({ width: 600, height: 400 });
  expect(manifest.settingsPages).toEqual([{ id: "keys", title: "Keys" }]);
  expect(manifest.settingRows).toEqual([
    { key: "compact", kind: "toggle", title: "Compact", help: "Fewer lines" },
  ]);
});

test("the build derives the parts, the view title, the icon and the kit that built it from the package", async () => {
  const directory = await built();
  const source = parseSourceManifest(written());
  const parts = { backend: true, renderer: true };
  await writeFile(join(directory, QUARK_PACKAGE.icon), "<svg/>");
  const plain = await Effect.runPromise(completeManifest(source, directory, parts, [], MAIN));
  expect(plain).toEqual({
    id: "sample",
    title: "Sample",
    version: "1.0.0",
    kit: KIT,
    description: "What sample does",
    backend: { entry: "matter/backend.mjs" },
    renderer: "matter/ui.js",
    window: { width: 600, height: 400 },
    ...MAIN,
    icon: "matter/icon.svg",
    operations: [],
  });

  // Styles appear with the stylesheet. A window takes the quark's own title.
  expect(() =>
    parseSourceManifest(written({ window: { width: 600, height: 400, title: "Short" } })),
  ).toThrow("title");
  await writeFile(join(directory, QUARK_PACKAGE.styles), "");
  const styled = await Effect.runPromise(completeManifest(source, directory, parts, [], MAIN));
  expect(styled).toMatchObject({ styles: [QUARK_PACKAGE.styles] });

  // The built quark.json is the manifest, and the host reads it back unchanged.
  await writeFile(join(directory, QUARK_FILE), JSON.stringify(styled));
  await expect(Effect.runPromise(readManifest(directory))).resolves.toEqual(styled);
});

test("a build refuses what an install would: a tool under a permission not declared once", async () => {
  const directory = await built();
  await writeFile(join(directory, QUARK_PACKAGE.icon), "<svg/>");
  const tool = {
    name: "matter_sample_act",
    title: "Act",
    effect: "write" as const,
    permission: "act",
    description: "Acts",
    service: "sample.agent",
    member: "act",
    inputSchema: { type: "object" as const },
  };
  // Refused as the source is read or as the package is made, either way.
  const complete = async (matter: Record<string, unknown>) =>
    Effect.runPromise(
      completeManifest(
        parseSourceManifest(written({ window: undefined, ...matter })),
        directory,
        { backend: true, renderer: false },
        [tool],
        undefined,
      ),
    );
  await expect(complete({})).rejects.toThrow("matter_sample_act");
  await expect(
    complete({
      permissions: [
        { id: "act", title: "Act" },
        { id: "act", title: "Act again" },
      ],
    }),
  ).rejects.toThrow();
  await expect(
    complete({
      permissions: [{ id: "act", title: "Act" }],
      settingsPages: [
        { id: "account", title: "Account" },
        { id: "account", title: "Account again" },
      ],
    }),
  ).rejects.toThrow();
  await expect(complete({ permissions: [{ id: "act", title: "Act" }] })).resolves.toMatchObject({
    id: "sample",
  });
});

test("a package's parts go together: a window and settings need a UI, tools a backend", async () => {
  const directory = await built();
  await writeFile(join(directory, QUARK_PACKAGE.icon), "<svg/>");
  const headless = parseSourceManifest(written({ window: undefined }));
  // A backend alone is a headless quark: no renderer, no view.
  await expect(
    Effect.runPromise(
      completeManifest(headless, directory, { backend: true, renderer: false }, [], undefined),
    ),
  ).resolves.not.toHaveProperty("renderer");
  await expect(
    Effect.runPromise(
      completeManifest(
        parseSourceManifest(written()),
        directory,
        { backend: true, renderer: false },
        [],
        undefined,
      ),
    ),
  ).rejects.toThrow();
  // Every problem at once, so one round of fixes is enough.
  await expect(
    Effect.runPromise(
      completeManifest(
        parseSourceManifest(written()),
        directory,
        { backend: false, renderer: false },
        [],
        undefined,
      ),
    ),
  ).rejects.toThrow();
  expect(
    partsProblems(
      { backend: false, renderer: false, themes: false, skills: false },
      { window: true, backgrounds: true, settingsPages: true, secrets: true },
    ),
  ).toHaveLength(5);
  expect(
    partsProblems(
      { backend: false, renderer: false, themes: false, skills: true },
      { window: false, backgrounds: false, settingsPages: false, secrets: false },
    ),
  ).toEqual([]);
  await expect(
    Effect.runPromise(
      completeManifest(
        headless,
        directory,
        {
          backend: false,
          renderer: false,
          skills: [{ name: "teach", description: "Teaches." }],
        },
        [],
        undefined,
      ),
    ),
  ).resolves.toMatchObject({ skills: [{ name: "teach", description: "Teaches." }] });
  // A UI with no view draws only its settings pages and Controller.
  await expect(
    Effect.runPromise(
      completeManifest(headless, directory, { backend: true, renderer: true }, [], undefined),
    ),
  ).resolves.not.toHaveProperty("window");
  await expect(
    Effect.runPromise(
      completeManifest(
        parseSourceManifest(
          written({ window: undefined, settingsPages: [{ id: "one", title: "One" }] }),
        ),
        directory,
        { backend: true, renderer: false },
        [],
        undefined,
      ),
    ),
  ).rejects.toThrow();
  await expect(
    Effect.runPromise(
      completeManifest(headless, directory, { backend: false, renderer: false }, [], undefined),
    ),
  ).rejects.toThrow();
  // An agent's tool is run by a backend: a quark that is only a UI has none to run it.
  const tool = {
    name: "matter_sample_read",
    title: "Read",
    effect: "read" as const,
    description: "Reads",
    service: "sample.agent",
    member: "read",
    inputSchema: { type: "object" as const },
  };
  const withTool = (backend: boolean) =>
    Effect.runPromise(
      completeManifest(headless, directory, { backend, renderer: true }, [tool], undefined),
    );
  await expect(withTool(false)).rejects.toThrow();
  await expect(withTool(true)).resolves.toMatchObject({ operations: [{ name: tool.name }] });
});

test("a tool's card names a card view of ui/views.ts, and the tool answers structured content", async () => {
  const directory = await built();
  await writeFile(join(directory, QUARK_PACKAGE.icon), "<svg/>");
  const tool = {
    name: "matter_sample_chart",
    title: "Chart",
    effect: "read" as const,
    description: "Charts",
    service: "sample.agent",
    member: "chart",
    inputSchema: { type: "object" as const },
    outputSchema: { type: "object" as const },
    card: "chart",
  };
  const complete = (
    operation: Record<string, unknown>,
    cards?: Record<string, { title: string }>,
  ) =>
    Effect.runPromise(
      completeManifest(
        parseSourceManifest(written({ window: undefined })),
        directory,
        { backend: true, renderer: true },
        [{ ...tool, ...operation }],
        cards ? { cards } : undefined,
      ),
    );
  await expect(complete({})).rejects.toThrow("matter_sample_chart");
  await expect(complete({}, { graph: { title: "Graph" } })).rejects.toThrow("chart");
  await expect(
    complete({ outputSchema: undefined }, { chart: { title: "Chart" } }),
  ).rejects.toThrow("outputSchema");
  await expect(complete({}, { chart: { title: "Chart" } })).resolves.toMatchObject({
    cards: { chart: { title: "Chart" } },
    operations: [{ card: "chart" }],
  });
});

test("a quark declares each secret once, by a key Matter's store keeps or a family's prefix, for a backend to keep", async () => {
  const secret = (key: string) => ({ key, title: "Token", description: "The service's token." });
  const family = (prefix: string) => ({ prefix, title: "Database", description: "Its login." });
  expect(parseSourceManifest(written({ secrets: [secret("token"), family("db:")] }))).toMatchObject(
    { secrets: [secret("token"), family("db:")] },
  );
  for (const secrets of [
    [secret("token"), secret("token")],
    [secret("../token")],
    [],
    [{ key: "token", title: "Token" }],
    [{ key: "token", prefix: "token:", title: "Token", description: "Both." }],
    [family("db:"), family("db:")],
    // A key or a prefix a declared prefix covers would be declared twice.
    [family("db:"), secret("db:main")],
    [family("db:"), family("db:main:")],
  ])
    expect(() => parseSourceManifest(written({ secrets }))).toThrow(SourceProblems);
  const directory = await built();
  await writeFile(join(directory, QUARK_PACKAGE.icon), "<svg/>");
  // The installed manifest keeps them, for Matter to check each request against.
  await expect(
    Effect.runPromise(
      completeManifest(
        parseSourceManifest(written({ secrets: [secret("token")] })),
        directory,
        { backend: true, renderer: true },
        [],
        MAIN,
      ),
    ),
  ).resolves.toMatchObject({ secrets: [secret("token")] });
  // A UI alone keeps none.
  await expect(
    Effect.runPromise(
      completeManifest(
        parseSourceManifest(written({ secrets: [secret("token")] })),
        directory,
        { backend: false, renderer: true },
        [],
        undefined,
      ),
    ),
  ).rejects.toThrow();
});

test("a required secret needs no settings page: its need sends the person to its row", async () => {
  const directory = await built();
  await writeFile(join(directory, QUARK_PACKAGE.icon), "<svg/>");
  const row = {
    key: "token",
    kind: "secret" as const,
    secret: "token",
    title: "Token",
    help: "The service's token",
    required: true as const,
  };
  const manifest = await Effect.runPromise(
    completeManifest(
      parseSourceManifest(
        written({ secrets: [{ key: "token", title: "Token", description: "The token." }] }),
      ),
      directory,
      { backend: true, renderer: true },
      [],
      MAIN,
      { settingRows: [row] },
    ),
  );
  expect(manifest.settingsPages).toBeUndefined();
  expect(manifest.settingRows).toEqual([row]);
});

test("declared kit retains exact versions and refuses non-version values", () => {
  expect(declaredKit({ kit: "2026.11.10.09" })).toBe("2026.11.10.09");
  for (const kit of [null, {}, 2026, "", "2026.13.10.09", " 2026.11.10.09", "2026.11.10.09\n"])
    expect(declaredKit({ kit })).toBeUndefined();
});
