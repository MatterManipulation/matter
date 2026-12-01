import { spawn } from "node:child_process";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { entryOf } from "../../installer/launchers.ts";
import { ownProcess } from "../../owned-process.ts";
import { matterFailure } from "../coded-error.ts";
import { issuesText } from "../errors.ts";
import { removeTree } from "../files.ts";
import { quarkIdSchema } from "../quark-id.ts";
import { jsonText, parseJson } from "./build-json.ts";
import { optional, reading, writing } from "./effects.ts";
import { fillKit } from "./fill-kit.ts";
import { QUARK_FILE, QUARK_SOURCE } from "./source-manifest.ts";

class NewNeedsId extends matterFailure<NewNeedsId>()("INVALID_INPUT", {
  message: "The new quark needs a name for its files.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: `Run matter-quark new <id> [--from <example>].\nmatter-quark new needs the quark's ID`,
}) {}
class QuarkIdUnfit extends matterFailure<QuarkIdUnfit>()("INVALID_INPUT", {
  fields: { id: Schema.String, reason: Schema.String },
  unsent: ["reason"],
  message: "That name can't be used for a quark's files.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ id, reason }) =>
    `Choose lowercase letters, digits and single hyphens, starting with a letter.\n${id} can't be a quark's ID: ${reason}`,
}) {}
/** `examples`: the ones there are. */
class NoSuchExample extends matterFailure<NoSuchExample>()("INVALID_INPUT", {
  fields: { example: Schema.String, examples: Schema.Array(Schema.String) },
  message: ({ example }) => `No example ${example}`,
  guidance: ({ examples }) => `Choose one of ${examples.join(", ")}.`,
}) {}
class FolderExists extends matterFailure<FolderExists>()("FOLDER_EXISTS", {
  fields: { folder: Schema.String },
  message: "A folder for this quark already exists here.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ folder }) =>
    `Choose another ID, or run it from another folder.\n${folder} is already there`,
}) {}
class NpmInstallFailed extends matterFailure<NpmInstallFailed>()("NPM_INSTALL_FAILED", {
  fields: { folder: Schema.String },
  message: "The quark's packages couldn't be installed.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ folder }) =>
    `Fix what npm said, then run npm install in ${folder}.\nnpm didn't install ${folder}'s packages`,
}) {}

/** The example a new quark starts from when none is named. */
const STARTER = "starter";

/** Each example `new` can start from, by name, in the kit's copy of Matter's
 * templates: the starter, `quark/`, and each folder of `examples/`. */
const examplesIn = Effect.fn("examplesIn")(function* (templates: string) {
  const examples = new Map([[STARTER, join(templates, "quark")]]);
  for (const entry of yield* Effect.promise(() =>
    readdir(join(templates, "examples"), { withFileTypes: true }),
  ))
    if (entry.isDirectory()) examples.set(entry.name, join(templates, "examples", entry.name));
  return examples;
});

/**
 * Makes `./<id>/`, a quark repository: the example, Matter's repository files
 * over it, and the quark named `id`; then the npm Matter carries installs its
 * packages. A folder already there is refused, and one this made is removed
 * if making it fails before npm runs. Resolves to the folder.
 */
export const newQuark = Effect.fn("newQuark")(function* (
  packages: string,
  id: string | undefined,
  from = STARTER,
) {
  if (id === undefined) return yield* new NewNeedsId();
  const parsed = Schema.decodeUnknownResult(quarkIdSchema, { onExcessProperty: "error" })(id);
  if (!Result.isSuccess(parsed))
    return yield* new QuarkIdUnfit({ id, reason: issuesText(parsed.failure) });
  const templates = join(packages, "@matter/sdk", "templates");
  const examples = yield* examplesIn(templates);
  const example = examples.get(from);
  if (!example) return yield* new NoSuchExample({ example: from, examples: [...examples.keys()] });
  const folder = resolve(id);
  yield* Effect.acquireUseRelease(
    reading(() => mkdir(folder)).pipe(
      Effect.catch(({ cause }) =>
        (cause as NodeJS.ErrnoException).code === "EEXIST"
          ? Effect.fail(new FolderExists({ folder }))
          : Effect.die(cause),
      ),
    ),
    () =>
      Effect.gen(function* () {
        yield* writing(() => cp(example, folder, { recursive: true }));
        yield* nameQuark(folder, id);
        yield* writing(() => cp(join(templates, "quark-repository"), folder, { recursive: true }));
        yield* keepDependencies(example, folder);
      }),
    (_, exit) =>
      Exit.isFailure(exit)
        ? removeTree(folder).pipe(Effect.catch(({ cause }) => Effect.die(cause)))
        : Effect.void,
  );
  // The repository's .npmrc holds npm to versions a day old or more, as Matter's own npm runs.
  const entry = yield* entryOf(packages, "npm", "npm").pipe(
    Effect.catch(({ cause }) => Effect.die(cause)),
  );
  const code = yield* Effect.scoped(
    Effect.gen(function* () {
      const npm = yield* ownProcess((leader) =>
        spawn(process.execPath, [entry, "install"], {
          ...leader,
          cwd: folder,
          stdio: "inherit",
        }),
      );
      const { code } = yield* npm.closed.pipe(Effect.catch(({ error }) => Effect.die(error)));
      yield* npm.release;
      return code;
    }),
  );
  if (code !== 0) return yield* new NpmInstallFailed({ folder });
  return folder;
});

/**
 * Names the quark in `folder` `id` wherever the starter or an example says
 * its ID: quark.json's `id`, with a title made from it and this kit, and a
 * provider's contract package, `@matter/<id>`, whose interfaces name it as
 * their `provider`. Its tests name no ID.
 */
const nameQuark = Effect.fn("nameQuark")(function* (folder: string, id: string) {
  const file = join(folder, QUARK_FILE);

  const manifest = parseJson(yield* Effect.promise(() => readFile(file, "utf8")));
  const title = id.charAt(0).toUpperCase() + id.slice(1).replaceAll("-", " ");
  yield* writeJson(file, { ...manifest, id, title });
  yield* fillKit(folder);
  const contract = join(folder, QUARK_SOURCE.contract);
  const offeredText = yield* optional(() => readFile(join(contract, "package.json"), "utf8"));

  const offered = offeredText === undefined ? undefined : parseJson(offeredText);
  if (!offered) return;
  yield* writeJson(join(contract, "package.json"), { ...offered, name: `@matter/${id}` });

  const named = `provider: ${jsonText(manifest.id)}`;
  for (const module of yield* Effect.promise(() => readdir(contract, { recursive: true }))) {
    if (!/\.tsx?$/.test(module)) continue;
    const text = yield* Effect.promise(() => readFile(join(contract, module), "utf8"));
    if (text.includes(named))
      yield* writing(() =>
        writeFile(
          join(contract, module),

          text.replaceAll(named, `provider: ${jsonText(id)}`),
        ),
      );
  }
});

/** The repository's package.json replaces the example's: the example's own
 * dependencies, such as a provider's contract it carries, join it. */
const keepDependencies = Effect.fn("keepDependencies")(function* (example: string, folder: string) {
  const own = yield* optional(() => readFile(join(example, "package.json"), "utf8"));
  if (own === undefined) return;
  const file = join(folder, "package.json");
  const repository = parseJson(yield* Effect.promise(() => readFile(file, "utf8")));
  const dependencies = { ...repository.dependencies, ...parseJson(own).dependencies };
  yield* writeJson(file, { ...repository, dependencies });
});

const writeJson = (file: string, value: unknown) =>
  writing(() => writeFile(file, `${jsonText(value, null, 2)}\n`));
