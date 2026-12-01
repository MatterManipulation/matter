import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { linkKit } from "../src/sdk/build/links.ts";
import { typeCheck } from "../src/sdk/build/type-check.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { tempFolder } from "./temp-folder.ts";

test("one compiler program accepts typed Effect handlers and refuses extra or missing members at their files", async () => {
  const directory = await tempFolder("implementation-types");
  await mkdir(join(directory, "src"));
  await Effect.runPromise(linkKit(directory, resolve("node_modules")));
  const bodies = {
    valid: "add: ({ by }) => Effect.succeed(by)",
    extra: "add: ({ by }) => Effect.succeed(by), extra: () => Effect.succeed(1)",
    missing: "",
  };
  const entries = [];
  for (const [name, body] of Object.entries(bodies)) {
    const entry = join(directory, `src/${name}.ts`);
    await writeFile(
      entry,
      `import { defineQuark, implement } from "@matter/sdk/backend";
import { defineService } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const service = defineService("data", { add: { input: { by: Schema.Finite }, output: Schema.Finite } });
export default defineQuark({ services: [service], start: Effect.succeed([implement(service, { ${body} })]) });`,
    );
    entries.push(entry);
  }
  let report = "";
  try {
    typeCheck(directory, entries);
  } catch (error) {
    const problem = problemOf(error);
    expect(problem.code).toBe("QUARK_BUILD_FAILED");
    report = problem.report ?? "";
  }
  const diagnostics = report.split("\n").filter((line) => /^src\//.test(line));
  expect(diagnostics).toEqual([
    expect.stringMatching(/^src\/extra\.ts.*TS2322.*never/),
    expect.stringMatching(/^src\/missing\.ts.*add/),
  ]);
});
