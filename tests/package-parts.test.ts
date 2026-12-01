import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { afterEach, expect, onTestFinished } from "vitest";
import { matterPackages } from "../src/installer/build.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { buildQuarkPackage, checkSkills } from "../src/sdk/build/quark-build.ts";
import { styleProblems } from "../src/sdk/build/style-check.ts";
import { scopeProblems } from "../src/sdk/build/style-scope.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { loadThemes } from "../src/server/themes.ts";
import { testTools } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { KIT_COMMAND, testHost, toolValue } from "./host-fixture.ts";
import { writePackage } from "./package-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const cleanups: (() => Promise<unknown>)[] = [];
async function root() {
  const folder = await tempFolder("parts");
  return folder;
}

it.live("a headless quark runs and serves its tools, and has no window", () =>
  Effect.promise(async () => {
    const folder = await root();
    const { home, installed } = await fixture(folder, { ui: false });
    const host = testHost(installed, home);
    cleanups.push(() => host.dispose());
    await host.start();
    const [quark] = host.state.quarks;
    expect(quark?.status, quark?.error).toBe("ready");
    expect(quark?.rendererUrl).toBeUndefined();
    expect(quark?.iconUrl).toBeDefined();
    await expect(toolValue(host, "matter_fixture_get")).resolves.toMatchObject({ value: 0 });
    // Matter's window tools offer no place to open it.
    const tools = testTools(home, {
      host,
      main: {
        windows: async () => ({
          ok: true,
          windows: [],
          layout: { name: "tiles", placements: ["tiled"] },
        }),
      },
    });
    onTestFinished(() => tools.dispose());
    const listed = JSON.parse(
      ((await tools.call(MATTER_TOOLS.windows, {})).content[0] as { text: string }).text,
    );
    expect(listed.quarks).toEqual([]);
  }),
);

it.live("a package with a UI and no backend is ready with nothing running", () =>
  Effect.promise(async () => {
    const folder = await root();
    const source = join(folder, "clock");
    await writePackage(source, { id: "clock", backend: undefined });
    const home = join(folder, "home");
    await installQuark(home, source);
    const host = testHost(await loadInstalledQuarks(home), home);
    cleanups.push(() => host.dispose());
    await host.start();
    const [quark] = host.state.quarks;
    expect(quark?.status, quark?.error).toBe("ready");
    expect(quark?.rendererUrl).toContain(QUARK_PACKAGE.renderer);
    // No process was started, so none is recorded.
    const recorded = await readFile(join(home, "processes.json"), "utf8").catch(() => "[]");
    expect(JSON.parse(recorded)).toEqual([]);
  }),
);

it.live(
  "the build copies a quark's skills, with Windows line endings too, and refuses one that doesn't name itself",
  () =>
    Effect.promise(async () => {
      const folder = await root();
      const directory = join(resolve("artifacts"), `parts-${Date.now()}`, "greeter");
      roots.push(join(directory, ".."));
      await cp(resolve("tests/fixtures/greeter"), directory, { recursive: true });
      const skill = join(directory, "skills", "greet", "SKILL.md");
      const build = (output: string) =>
        Effect.runPromise(buildQuarkPackage({ directory, output, typeCheck: false }));
      await mkdir(join(directory, "skills", "greet"), { recursive: true });
      await writeFile(
        skill,
        "---\nname: greet\ndescription: Say hello through the Greeter.\n---\n\nCall greeter_hello.\n",
      );
      await build(join(folder, "good"));
      expect(await readFile(join(folder, "good", "skills", "greet", "SKILL.md"), "utf8")).toContain(
        "greeter_hello",
      );
      // The manifest names each skill and when to use it, for Matter to list to agents.
      const manifest = JSON.parse(await readFile(join(folder, "good", "quark.json"), "utf8"));
      expect(manifest.skills).toEqual([
        { name: "greet", description: "Say hello through the Greeter." },
      ]);
      // The package is a Claude plugin of its skills, named after the quark.
      expect(
        JSON.parse(await readFile(join(folder, "good", QUARK_PACKAGE.claudePlugin), "utf8")),
      ).toEqual({ name: "matter-greeter" });
      // As a Windows checkout leaves it.
      await writeFile(
        skill,
        "---\r\nname: greet\r\ndescription: Say hello through the Greeter.\r\n---\r\n\r\nCall greeter_hello.\r\n",
      );
      expect(await Effect.runPromise(checkSkills(directory, "greeter"))).toEqual(manifest.skills);
      // A plugin manifest inside skills/, which would name a skill as another
      // quark's, is refused, named, wherever it is.
      for (const manifest of ["greet/.codex-plugin/plugin.json", ".claude-plugin/plugin.json"]) {
        const file = join(directory, "skills", manifest);
        await mkdir(join(file, ".."), { recursive: true });
        await writeFile(file, JSON.stringify({ name: "matter-other" }));
        const said = await Effect.runPromise(checkSkills(directory, "greeter")).then(
          () => "built",
          (error) => `${error.code}: ${error.agentGuidance}`,
        );
        expect(said).toContain("QUARK_SKILL_REFUSED");
        expect(said).toContain(`skills/${manifest}`);
        await rm(join(file, ".."), { recursive: true });
      }
      await writeFile(skill, "---\nname: wave\ndescription: Wave.\n---\n");
      await expect(Effect.runPromise(checkSkills(directory, "greeter"))).rejects.toThrow();
      // A quark with no skills is no plugin.
      await rm(join(directory, "skills"), { recursive: true });
      await build(join(folder, "none"));
      await expect(readFile(join(folder, "none", QUARK_PACKAGE.claudePlugin))).rejects.toThrow();
    }),
);

it.live(
  "the build refuses a skill whose name with its quark's passes the 129 characters Codex takes",
  () =>
    Effect.promise(async () => {
      const directory = join(resolve("artifacts"), `long-${Date.now()}`, "theme");
      roots.push(join(directory, ".."));
      await cp(resolve("templates/examples/theme"), directory, { recursive: true });
      const name = "s".repeat(64);
      await mkdir(join(directory, "skills", name), { recursive: true });
      await writeFile(
        join(directory, "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: Use for a long name.\n---\n`,
      );
      const build = async (id: string) => {
        const manifest = join(directory, "quark.json");
        await writeFile(
          manifest,
          JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")), id }),
        );
        await Effect.runPromise(checkSkills(directory, id));
      };
      // matter-<id>:<name>: 7 + 57 + 1 + 64 is 129.
      await build(`t${"h".repeat(56)}`);
      let said = "";
      await build(`t${"h".repeat(57)}`).catch((error) => {
        said = error.code;
      });
      expect(said).toContain("QUARK_SKILL_REFUSED");
    }),
);

it.live(
  "the build refuses a UI whose styles name their own font or reach beyond its UI, saying where",
  () =>
    Effect.promise(async () => {
      const directory = join(resolve("artifacts"), `styles-${Date.now()}`, "starter");
      roots.push(join(directory, ".."));
      await cp(resolve("templates/quark"), directory, { recursive: true });
      const styles = join(directory, "ui", "styles.css");
      const before = await readFile(styles, "utf8");
      await writeFile(
        styles,
        `${before}\n.brand {\n  font-family: "Inter", sans-serif;\n}\n:root {\n  --gap: 4px;\n}\n@keyframes spin {\n  to {\n    opacity: 0;\n  }\n}\n`,
      );
      const line = before.split("\n").length + 2;
      const css = await readFile(styles, "utf8");
      const output = [
        ...styleProblems(css, "ui/styles.css"),
        ...scopeProblems(css, "ui/styles.css", "starter"),
      ].join("\n");
      for (const at of [line, line + 2, line + 5]) expect(output).toContain(`ui/styles.css:${at}:`);
    }),
);

it.live("the build lists method tools and agent forks", () =>
  Effect.promise(async () => {
    const folder = await root();
    const directory = join(resolve("artifacts"), `tools-${Date.now()}`, "starter");
    roots.push(join(directory, ".."));
    await cp(resolve("templates/quark"), directory, { recursive: true });
    const build = (name: string) =>
      Effect.runPromise(
        buildQuarkPackage({ directory, output: join(folder, name), typeCheck: false }),
      );
    await build("listed");
    expect(
      JSON.parse(await readFile(join(folder, "listed", "quark.json"), "utf8")).operations.map(
        (operation: { name: string }) => operation.name,
      ),
    ).toEqual([
      "matter_starter_items",
      "matter_starter_add",
      "matter_starter_toggle",
      "matter_starter_remove",
    ]);
    // Only a quark that declares forks offers forks of its agents.
    expect(
      JSON.parse(await readFile(join(folder, "listed", "quark.json"), "utf8")),
    ).not.toHaveProperty("forks");
    const index = join(directory, "src", "index.ts");
    const entry = await readFile(index, "utf8");
    await writeFile(
      index,
      entry
        .replace("services: [List]", "services: [List, Forks]")
        .replace(
          "import { randomUUID }",
          'import { Forks } from "@matter/sdk/backend";\nimport { randomUUID }',
        )
        .replace(
          "implement(List, {",
          'implement(Forks, { fork: () => Effect.succeed({ key: "fork" }) }),\n      implement(List, {',
        ),
    );
    await build("forks");
    expect(JSON.parse(await readFile(join(folder, "forks", "quark.json"), "utf8")).forks).toBe(
      true,
    );
    await writeFile(index, entry);
  }),
);

it.live(
  "a package of themes builds, installs with nothing running, and its themes join the list under its own IDs",
  () =>
    Effect.promise(async () => {
      const folder = await root();
      const source = join(resolve("artifacts"), `themes-${Date.now()}`, "dawn");
      roots.push(join(source, ".."));
      await mkdir(join(source, "themes", "first-light"), { recursive: true });
      await writeFile(
        join(source, "quark.json"),
        JSON.stringify({
          id: "dawn",
          title: "Dawn",
          version: "1.0.0",
          kit: "2026.11.29.21",
          description: "Themes for the early hours.",
        }),
      );
      await writeFile(join(source, "icon.svg"), "<svg/>");
      await cp(
        resolve("src/themes/tokyo-night/colors.toml"),
        join(source, "themes", "first-light", "colors.toml"),
      );
      const output = join(folder, "package");
      await Effect.runPromise(buildQuarkPackage({ directory: source, output }));
      const home = join(folder, "home");
      await installQuark(home, output);
      const [quark] = await loadInstalledQuarks(home);
      expect(quark?.manifest.themes).toEqual(["first-light"]);
      const host = testHost(await loadInstalledQuarks(home), home);
      cleanups.push(() => host.dispose());
      await host.start();
      expect(host.state.quarks[0]?.status).toBe("ready");
      expect(host.state.quarks[0]?.rendererUrl).toBeUndefined();
      const read = Option.getOrUndefined(
        await Effect.runPromise(
          loadThemes(resolve("src/themes"), [
            {
              id: "dawn",
              title: "Dawn",
              directory: join(quark?.directory ?? "", QUARK_PACKAGE.themes),
              names: quark?.manifest.themes ?? [],
            },
          ]),
        ),
      );
      const themes = read?.themes ?? [];
      expect(themes.find((theme) => theme.id === "dawn/first-light")).toMatchObject({
        name: "First Light",
        source: "quark",
        quark: { id: "dawn", title: "Dawn" },
      });
      // The built-in of the same palette is untouched: a package theme never replaces one.
      expect(themes.find((theme) => theme.id === "tokyo-night")?.source).toBe("built-in");

      await writeFile(join(source, "themes", "first-light", "colors.toml"), 'mode = "dusk"\n');
      await expect(
        Effect.runPromise(buildQuarkPackage({ directory: source, output })),
      ).rejects.toThrow("first-light");
    }),
);

it.live("a failed build leaves the package built before, and the build after it runs", () =>
  Effect.promise(async () => {
    const folder = await root();
    const source = join(folder, "dawn");
    const colors = join(source, "themes", "first-light", "colors.toml");
    await mkdir(join(colors, ".."), { recursive: true });
    await writeFile(
      join(source, "quark.json"),
      JSON.stringify({
        id: "dawn",
        title: "Dawn",
        version: "1.0.0",
        kit: "2026.11.30.05",
        description: "Early themes.",
      }),
    );
    await writeFile(join(source, "icon.svg"), "<svg/>");
    const palette = await readFile(resolve("src/themes/tokyo-night/colors.toml"), "utf8");
    const output = join(folder, "dist");
    const build = () => {
      try {
        execFileSync(process.execPath, [KIT_COMMAND, "build", source, "--out", output], {
          stdio: "pipe",
        });
        return "built";
      } catch (error) {
        return String((error as { stderr?: Buffer }).stderr ?? "");
      }
    };
    const builtVersion = async () =>
      JSON.parse(await readFile(join(output, "quark.json"), "utf8")).version;

    await writeFile(colors, palette);
    expect(build()).toBe("built");
    await writeFile(colors, 'mode = "dusk"\n');
    // It names the file it couldn't use.
    expect(build()).toContain("colors.toml");
    expect(await builtVersion()).toBe("1.0.0");
    await writeFile(colors, palette);
    await writeFile(
      join(source, "quark.json"),
      JSON.stringify({
        id: "dawn",
        title: "Dawn",
        version: "1.0.1",
        kit: "2026.11.30.05",
        description: "Early themes.",
      }),
    );
    expect(build()).toBe("built");
    expect(await builtVersion()).toBe("1.0.1");
    // Nothing of the failed build is left beside the package.
    expect(await readdir(folder)).toEqual(["dawn", "dist"]);
  }),
);

it.live(
  "a consumer in a folder of its own builds against its installed provider's contract by name, and records the members of the version its source names",
  () =>
    Effect.promise(async () => {
      const folder = await root();
      const home = join(folder, "home");
      const write = async (path: string, text: string) => {
        await mkdir(join(path, ".."), { recursive: true });
        await writeFile(path, text);
      };
      const manifest = (id: string, title: string) =>
        JSON.stringify({
          id,
          title,
          version: "1.0.0",
          kit: "2026.11.29.21",
          description: `${title} for a test.`,
        });
      // A provider, with its contract in public/ as a package named @matter/tally:
      // two versions, whose count differs.
      const tally = join(folder, "tally");
      await write(join(tally, "quark.json"), manifest("tally", "Tally"));
      await write(join(tally, "icon.svg"), "<svg/>");
      await write(
        join(tally, "public", "package.json"),
        JSON.stringify({
          name: "@matter/tally",
          version: "1.0.0",
          type: "module",
          exports: { "./api": "./api.ts" },
        }),
      );
      await write(
        join(tally, "public", "api.ts"),
        `import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const tally = publicInterface({ provider: "tally", name: "api" }, {
  v1: { count: { output: Schema.Finite } },
  v2: { count: { output: Schema.Struct({ count: Schema.Finite }) } },
});`,
      );
      await write(
        join(tally, "src", "index.ts"),
        `import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { tally } from "../public/api.ts";
export default defineQuark({ services: [tally.v1, tally.v2], start: Effect.succeed([
  implement(tally.v1, { count: () => Effect.succeed(7) }),
  implement(tally.v2, { count: () => Effect.succeed({ count: 7 }) }),
]) });`,
      );
      // A consumer in a folder of its own, like an agent's workshop copy: no
      // packages, and the contract only by name, through a file of its own.
      const reader = join(folder, "reader");
      await write(join(reader, "quark.json"), manifest("reader", "Reader"));
      await write(join(reader, "icon.svg"), "<svg/>");
      await write(
        join(reader, "src", "gluons", "tally.ts"),
        `export { tally } from "@matter/tally/api";`,
      );
      await write(
        join(reader, "src", "index.ts"),
        `import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { tally } from "./gluons/tally.ts";
export default defineQuark({ services: [], uses: [tally.v1], start: Effect.succeed([]) });`,
      );
      // What the build records is under test, not its diagnostics. Each is
      // built as an install builds it: beside Matter's packages and the
      // contract of each provider installed.
      const build = async (directory: string, id: string) => {
        const contracts = (await loadInstalledQuarks(home)).map((quark) => ({
          name: `@matter/${quark.manifest.id}`,
          owner: quark.manifest.id,
          directory: join(quark.directory, QUARK_PACKAGE.contract),
        }));
        await Effect.runPromise(
          matterPackages(resolve("node_modules"), join(directory, "node_modules"), contracts),
        );
        const output = join(folder, "built", id);
        await Effect.runPromise(buildQuarkPackage({ directory, output, typeCheck: false }));
        return installQuark(home, output, { source: { kind: "folder", path: directory } });
      };
      const provided = (await build(tally, "tally")).exports?.["tally.api"];
      expect(Object.keys(provided ?? {})).toEqual(["1", "2"]);
      expect(provided?.[1]).not.toEqual(provided?.[2]);
      // Every member of the version its source names, as its provider built them.
      expect((await build(reader, "reader")).optionalDependencies).toEqual({
        tally: { "tally.api": { version: 1, members: provided?.[1] } },
      });
    }),
);
