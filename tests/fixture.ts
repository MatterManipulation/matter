import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as Schema from "effect/Schema";
import { build } from "esbuild";
import { startHome } from "../src/home/home-format.ts";
import { packageRuntime } from "../src/installer/package-runtime.ts";
import { readDeclarationBundle } from "../src/sdk/build/declaration-process.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { QUARK_FILE } from "../src/sdk/build/source-manifest.ts";
import { TEST_BUILDS_VARIABLE } from "../src/sdk/build/test-target.ts";
import { inputJsonSchema, outputJsonSchema } from "../src/sdk/build/wire-json-schema.ts";
import type { QuarkManifest } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { failureOf } from "../src/sdk/errors.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { type AnyMethodRef, SERVICE } from "../src/sdk/service.ts";
import { toolName } from "../src/sdk/tool-names.ts";
import { List } from "../templates/quark/src/service.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { Greeter } from "./fixtures/greeter/src/service.ts";
import { type FixtureOptions, OPTIONS_FILE } from "./fixtures/host-quark/src/options.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";

/** The fingerprint a fixture exports, and its consumers were built against,
 * unless a test gives another. */
const FIXTURE_FINGERPRINT = "f".repeat(64);

/** The fixture's backend, bundled once in this test process: the options
 * written beside each copy (`OPTIONS_FILE`) are what tell fixtures apart. */
let bundled: Promise<string> | undefined;
const fixtureBundle = () => {
  bundled ??= (async () => {
    const builds = process.env[TEST_BUILDS_VARIABLE];
    if (!builds) throw new Error(`${TEST_BUILDS_VARIABLE} isn't set: run the suite's global setup`);
    const folder = await mkdtemp(join(builds, "fixture-"));
    await build({
      entryPoints: [resolve("tests/fixtures/host-quark/src/index.ts")],
      outfile: join(folder, basename(QUARK_PACKAGE.backend.entry)),
      bundle: true,
      platform: "node",
      format: "esm",
      external: ["effect", "effect/*", "better-sqlite3"],
      sourcemap: true,
      // Its sources resolve from wherever the bundle is copied.
      sourceRoot: `${pathToFileURL(folder).href}/`,
    });
    return folder;
  })();
  return bundled;
};
/** The declarations each set of options gives, read once. */
const declared = new Map<string, ReturnType<typeof readDeclarationBundle>>();
export async function fixture(root: string, options: FixtureOptions = {}) {
  const id = options.id ?? "fixture";
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error("Invalid fixture identity");
  const exported = options.exports ?? { [`${id}.workspace`]: 1 };
  const title = options.title ?? (id === "fixture" ? "Fixture" : id);
  const source = join(root, `source-${id}`);
  const backend = join(source, QUARK_PACKAGE.backend.entry);
  await cp(await fixtureBundle(), dirname(backend), { recursive: true });
  const written = JSON.stringify(options);
  await writeFile(join(dirname(backend), OPTIONS_FILE), written);
  const reading = declared.get(written) ?? readDeclarationBundle(backend, backend, id);
  declared.set(written, reading);
  const { declarations, operations } = await reading;
  if (options.ui !== false)
    await writeFile(join(source, QUARK_PACKAGE.renderer), "export default {};");
  await writeFile(join(source, QUARK_PACKAGE.icon), "<svg/>");
  if (options.sql)
    await cp(
      dirname(createRequire(import.meta.url).resolve("better-sqlite3/package.json")),
      join(source, "node_modules/better-sqlite3"),
      { recursive: true, dereference: true },
    );
  if (options.skill) {
    const { name, description, body, file, crlf } = options.skill;
    const folder = join(source, QUARK_PACKAGE.skills, name);
    await mkdir(folder, { recursive: true });
    const text = `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
    await writeFile(join(folder, "SKILL.md"), crlf ? text.replaceAll("\n", "\r\n") : text);
    if (file) await writeFile(join(folder, file), "beside the skill");
  }
  await writeFile(
    join(source, QUARK_FILE),
    JSON.stringify({
      id,
      title,
      version: "1.0.0",
      ...declarations,
      ...(options.dependency?.undeclared ? { optionalDependencies: {} } : {}),
      kit: KIT,
      builtWith: KIT,
      // Built by this Matter, as main's graph reads a package it may run.
      ...(options.thisRuntime ? { runtime: packageRuntime() } : {}),
      exports: Object.fromEntries(
        Object.entries(exported).map(([address, version]) => [
          address,
          { [version]: { getState: options.fingerprint ?? FIXTURE_FINGERPRINT } },
        ]),
      ),
      ...(options.dependency && !options.dependency.undeclared
        ? {
            optionalDependencies: {
              [options.dependency.quark]: {
                [options.dependency.service]: {
                  version: options.dependency.version ?? 1,
                  members: { getState: options.dependency.fingerprint ?? FIXTURE_FINGERPRINT },
                },
              },
            },
          }
        : {}),
      backend: QUARK_PACKAGE.backend,
      ...(options.ui === false
        ? {}
        : {
            views: {
              main: {
                title: "Main",
                params: { type: "object", properties: {}, additionalProperties: false },
              },
            },
            renderer: QUARK_PACKAGE.renderer,
            window: { title, width: 600, height: 400 },
          }),
      icon: QUARK_PACKAGE.icon,
      ...(options.skill
        ? { skills: [{ name: options.skill.name, description: options.skill.description }] }
        : {}),
      description: `${title} documentation`,
      // What its secret methods are given: keys its tests use, a family of them, and none other.
      secrets: [
        { prefix: "postgres:", title: "Postgres", description: "A database's credentials" },
        ...["database", "token"].map((key) => ({
          key,
          title: key,
          description: `The ${key} the fixture keeps`,
        })),
      ],
      ...(options.permission
        ? {
            permissions: [{ id: options.permission, title: "Act as the person" }],
          }
        : {}),
      operations:
        options.operationDefinitions?.map((definition) => ({
          ...operations[0],
          ...definition,
        })) ??
        operations.map((operation) =>
          options.twoWordTool
            ? operation
            : {
                ...operation,
                name: options.operationName ?? `matter_${id}_get`,
                service: `${id}.agent`,
                member: options.operationMember ?? "get",
                ...(options.operationEffect ? { effect: options.operationEffect } : {}),
                inputSchema:
                  declarations.services?.[`${id}.agent`]?.[options.operationMember ?? "get"]
                    ?.input ?? operation.inputSchema,
              },
        ),
    } as QuarkManifest),
  );
  const home = join(root, "home");
  startHome(home);
  await installQuark(home, source);
  return { source, home, installed: await loadInstalledQuarks(home) };
}
/** Whether something accepts a connection on a loopback port. */
export function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}
export function bridgeForSupervisor(
  supervisor: import("./host-fixture.ts").Supervisor,
): DesktopBridge {
  return desktopBridge({
    state: async () => supervisor.state,
    subscribe: (listener) => supervisor.subscribe(listener),
    subscribeServices: (listener) => supervisor.subscribeServices(listener),
    watch: async (id, service, member, watch, run, input) =>
      supervisor.watch(id, service, member, watch, run, input),
    unwatch: async (id, watch) => supervisor.unwatch(id, watch),
    call: async (quarkId, { run, ...call }, signal) => {
      const requestId = crypto.randomUUID();
      signal.addEventListener("abort", () => supervisor.cancel(requestId), { once: true });
      try {
        return { ok: true, value: await supervisor.callForRun(quarkId, requestId, call, run) };
      } catch (error) {
        return { ok: false, error: failureOf(error) };
      }
    },
    setPermission: async (installation, _revision, id, allowed) => {
      const { installations, seeWindows } = supervisor.state.permissions;
      const switches = { ...(installations[installation] ?? {}), [id]: allowed };
      supervisor.setPermissions({
        installations: { ...installations, [installation]: switches },
        seeWindows,
      });
    },
  });
}

/** Tool definitions an installed catalog must keep exactly: the starter's and
 * the Greeter's, and one with every kind of schema and annotation. */
export function sourceMcpTools() {
  const tools = {
    rich: {
      title: "A rich tool",
      description: "Every schema shape an agent tool uses.",
      input: {
        env: Schema.Literals(["stage", "prod"]).annotate({ description: "Where." }),
        limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
        filter: Schema.optionalKey(
          Schema.Struct({ field: Schema.String, values: Schema.Array(Schema.String) }),
        ),
        inputs: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      },
      read: true as const,
      outside: true as const,
      permission: "rich",
      card: {
        view: "rows",
        result: { rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) },
      },
    },
  };
  // Served by the fixture quark, each named as the build names its own tools.
  const declared = [List, Greeter].flatMap((service) =>
    Object.keys(service[SERVICE].members).flatMap((member) => {
      const ref = (service as unknown as Record<string, AnyMethodRef>)[member];
      if (ref?.kind !== "method" || !ref.spec.tool) return [];
      const tool = ref.spec.tool;
      return [
        {
          name: member,
          title: tool.title,
          description: tool.description,
          inputSchema: inputJsonSchema(ref.input, Object.keys(ref.spec.input ?? {}).length, member),
          annotations: {
            readOnlyHint: tool.read === true,
            openWorldHint: tool.outside === true,
            destructiveHint: tool.destructive === true,
          },
          execution: { taskSupport: "forbidden" as const },
        },
      ];
    }),
  );
  return [
    ...declared,
    ...Object.entries(tools).map(([name, tool]) => ({
      name,
      title: tool.title,
      description: tool.description,
      inputSchema: fixtureToolSchema(
        Schema.Struct(tool.input),
        true,
      ) as import("@modelcontextprotocol/sdk/types.js").Tool["inputSchema"],
      outputSchema: fixtureToolSchema(
        Schema.Struct(tool.card.result),
        false,
      ) as import("@modelcontextprotocol/sdk/types.js").Tool["outputSchema"],
      annotations: { readOnlyHint: true, openWorldHint: true },
      execution: { taskSupport: "forbidden" as const },
      _meta: { "matter/permission": tool.permission, "matter/card": tool.card.view },
    })),
  ]
    .map((listed) => ({ ...listed, name: toolName("fixture", listed.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The fixture retains the input/output stripping advertised by its original tools. */
function fixtureToolSchema(schema: Schema.Top, input: boolean): Record<string, unknown> {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key, field]) => !(input && key === "additionalProperties" && field === false))
        .map(([key, field]) => [key, walk(field)]),
    );
  };
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    ...(walk(
      input
        ? inputJsonSchema(
            schema,
            Object.keys(schema.ast._tag === "Objects" ? schema.ast.propertySignatures : []).length,
            "fixture",
          )
        : outputJsonSchema(schema, "fixture"),
    ) as object),
  };
}
