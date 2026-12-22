import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { DATE_VERSION } from "../date-version.ts";
import { KIT } from "../kit-version.ts";
import { QUARK_LIMITS } from "../limits.ts";
import { isOneLine } from "../one-line-rule.ts";
import { COMMAND_KEY, COMMAND_LIMITS } from "../quark-commands.ts";
import { QUARK_TITLE_MAX, quarkIdProblem } from "../quark-id-rules.ts";
import { QUARK_PLATFORMS } from "../quark-platforms.ts";
import { toolPrefix } from "../tool-names.ts";
import { VIEW_NAME } from "../views.ts";
import { INTERFACE_VERSION } from "./contract-identity.ts";
import { decodeBuildSchema } from "./schema-issues.ts";
import { stripObject } from "./strip-object.ts";
import { toolSchemaProblem } from "./tool-json-schema.ts";

const quarkIdSchema = Schema.String.check(Schema.makeFilter(quarkIdProblem));
const quarkTitleSchema = Schema.String.check(
  Schema.isBetweenCodePoints(1, QUARK_TITLE_MAX),
  Schema.makeFilter(isOneLine, { message: "One line, with no control characters" }),
);
const kitVersionSchema = Schema.String.check(
  Schema.isPattern(DATE_VERSION, {
    message: "a kit version is the UTC date and hour yyyy.mm.dd.hh",
  }),
);

/** What MCP asks of a tool's schema: a JSON Schema of an object. */
const objectSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("object"),
    properties: Schema.optional(
      Schema.Record(
        Schema.String,
        Schema.mutableKey(
          Schema.declare(
            (value): value is object =>
              value !== null && (typeof value === "object" || typeof value === "function"),
          ),
        ),
      ),
    ),
    required: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  }).mapFields(Struct.map(Schema.mutableKey)),
  [Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown))],
);
/** A tool's schema as its package wrote it. Reading checks it and hands back
 * the same value, never a copy rebuilt field by field: an agent reads this
 * text in every session, keys in the order they were written. */
const jsonObject = Schema.declare(
  (value): value is typeof objectSchema.Type => Schema.is(objectSchema)(value),
  { expected: 'a JSON Schema of an object: { "type": "object", … }' },
);
const toolFields = {
  name: Schema.String,
  title: Schema.optional(Schema.String),
  icons: Schema.optional(
    Schema.mutable(
      Schema.Array(
        stripObject(
          Schema.Struct({
            src: Schema.String,
            mimeType: Schema.optional(Schema.String),
            sizes: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
            theme: Schema.optional(Schema.Literals(["light", "dark"])),
          }).mapFields(Struct.map(Schema.mutableKey)),
        ),
      ),
    ),
  ),
  description: Schema.optional(Schema.String),
  inputSchema: jsonObject,
  outputSchema: Schema.optional(jsonObject),
  annotations: Schema.optional(
    stripObject(
      Schema.Struct({
        title: Schema.optional(Schema.String),
        readOnlyHint: Schema.optional(Schema.Boolean),
        destructiveHint: Schema.optional(Schema.Boolean),
        idempotentHint: Schema.optional(Schema.Boolean),
        openWorldHint: Schema.optional(Schema.Boolean),
      }).mapFields(Struct.map(Schema.mutableKey)),
    ),
  ),
  execution: Schema.optional(
    stripObject(
      Schema.Struct({
        taskSupport: Schema.optional(Schema.Literals(["required", "optional", "forbidden"])),
      }).mapFields(Struct.map(Schema.mutableKey)),
    ),
  ),
  _meta: Schema.optional(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown))),
};

/** The installed manifest's schema: what a built package's quark.json says.
 * The build checks a package against it, and Matter checks every package it
 * installs or loads. */
const relativeFile = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_./-]+$/)).check(
  Schema.makeFilter(
    (value) =>
      !value.startsWith("/") &&
      value.split("/").every((part) => part !== ".." && part !== "." && part !== ""),
    { message: "Entrypoints must stay inside the package" },
  ),
);
/** The longest tool name, so a client's own prefix still fits its limit. */
const TOOL_NAME_MAX = 48;
/** What a tool name may be, as the build's refusal and the guide say it. */
const TOOL_NAME_RULE = `letters, digits, _ and -, starting with a letter, at most ${TOOL_NAME_MAX} characters`;

/** A settings page's or a permission's ID. IDs key records, so none is a name
 * a plain object inherits (`constructor` would read Object's). */
const idSchema = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,63}$/)).check(
  Schema.makeFilter((value) =>
    ((value) => !Object.hasOwn(Object.prototype, value))(value)
      ? undefined
      : `${JSON.stringify(value)} is a reserved name; choose another ID`,
  ),
);
const id = idSchema;
/** A secret's key, as quark.json declares it and Matter's store keeps it. */
export const SECRET_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const secretText = {
  title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(60)),
  description: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(300)),
};
/** One secret quark.json declares, by its key, or a family of them, every key
 * that starts with its prefix; with what the person reads when asked for it. */
const secretDeclaration = Schema.Union([
  Schema.Struct({
    key: Schema.String.check(
      Schema.isPattern(SECRET_KEY, {
        message:
          "a secret's key is up to 128 letters, digits and . _ : -, starting with a letter or digit",
      }),
    ),
    ...secretText,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    prefix: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,126}$/, {
        message:
          "a secret's prefix is the start of a key: up to 127 letters, digits and . _ : -, starting with a letter or digit",
      }),
    ),
    ...secretText,
  }).mapFields(Struct.map(Schema.mutableKey)),
]);
export type SecretDeclaration = typeof secretDeclaration.Type;
/** What a declaration names: its key, or its prefix. */
const declaredName = (secret: SecretDeclaration) => ("key" in secret ? secret.key : secret.prefix);

/** The declaration `key` falls under: its own, or the family whose prefix it
 * starts with; none for a key the quark doesn't declare, or one no store
 * could keep (`SECRET_KEY`), so every check refuses it before a Save. */
export const declaredSecret = (
  secrets: readonly SecretDeclaration[] | undefined,
  key: string,
): SecretDeclaration | undefined =>
  SECRET_KEY.test(key)
    ? secrets?.find((secret) =>
        "key" in secret ? secret.key === key : key.startsWith(secret.prefix),
      )
    : undefined;
/** A version's members, each with the SHA-256 of its wire shape, in hex
 * (`memberFingerprints`). */
const members = Schema.Record(
  Schema.String.check(Schema.isMinCodePoints(1)),
  Schema.mutableKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
);
/** Each public interface it serves, by address: its versions, each with its
 * members. */
const interfaces = Schema.Record(
  Schema.String.check(Schema.isMinCodePoints(1)),
  Schema.mutableKey(
    Schema.Record(
      Schema.String.check(Schema.isPattern(INTERFACE_VERSION)),
      Schema.mutableKey(members),
    ).check(
      Schema.makeFilter((versions) => Object.keys(versions).length > 0, {
        message: "An interface exports a version",
      }),
    ),
  ),
);
/** An interface as a consumer was built against it: the version its source
 * names, and every member of that version as it was built. */
const usedInterface = Schema.Struct({
  version: Schema.Int.check(
    Schema.makeFilter((version) => INTERFACE_VERSION.test(String(version)), {
      message: "Invalid input",
    }),
  ),
  members,
}).mapFields(Struct.map(Schema.mutableKey));
/** Provider quark ID -> the public interfaces used of it, by service ID. */
const used = Schema.optional(
  Schema.Record(
    quarkIdSchema,
    Schema.mutableKey(
      Schema.Record(
        Schema.String.check(Schema.isMinCodePoints(1)),
        Schema.mutableKey(usedInterface),
      ).check(
        Schema.makeFilter((value) => Object.keys(value).length > 0, {
          message: "A dependency names the interfaces it uses",
        }),
      ),
    ),
  ),
);
/** A method's or tool's own deadline, in place of the 30 s a call has
 * otherwise. It waits while a confirmation the call asked for is open, and
 * nothing ends the call sooner. */
const timeoutMs = Schema.Int.check(Schema.isGreaterThan(0)).check(
  Schema.isLessThanOrEqualTo(QUARK_LIMITS.callMaxMs),
);
/**
 * A command as a built manifest lists it (`defineCommands`, read by the
 * build). What it does is one of three, and never two: `action.run`, a method
 * by its service's whole address (`notes.notes`); `action.open`, a view, with
 * the params the build checked against it; or no `action`, a window's own
 * command, which `useCommand` handles.
 */
const manifestCommand = Schema.Struct({
  key: Schema.String.check(Schema.isPattern(COMMAND_KEY)),
  title: Schema.String.check(Schema.isBetweenCodePoints(1, COMMAND_LIMITS.titleChars)),
  keys: Schema.mutable(
    Schema.Array(Schema.String.check(Schema.isBetweenCodePoints(1, COMMAND_LIMITS.keyChars))),
  ).check(Schema.isMaxLength(COMMAND_LIMITS.keys)),
  inFields: Schema.optional(Schema.Literal(true)),
  action: Schema.optional(
    Schema.Union([
      Schema.Struct({
        run: Schema.Struct({
          service: Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
          member: Schema.String.check(Schema.isBetweenCodePoints(1, 64)),
        }).mapFields(Struct.map(Schema.mutableKey)),
      }),
      Schema.Struct({
        open: Schema.String.check(Schema.isPattern(VIEW_NAME)),
        params: Schema.optional(Schema.Unknown),
      }),
    ]),
  ),
}).mapFields(Struct.map(Schema.mutableKey));
export type ManifestCommand = typeof manifestCommand.Type;

/** What a manifest declares for one method, by its service's route: its own
 * entry and no other, so a name every object has (`toString`) is undeclared
 * like any name the quark never wrote. A state with an input is no method. */
export function declaredMethod(
  manifest: Pick<typeof manifestObject.Type, "services">,
  service: string,
  member: string,
) {
  const declared = declaredMember(manifest, service, member);
  return declared?.follow ? undefined : declared;
}
/** What a manifest declares for one state with an input, as `declaredMethod`. */
export function declaredFollow(
  manifest: Pick<typeof manifestObject.Type, "services">,
  service: string,
  member: string,
) {
  const declared = declaredMember(manifest, service, member);
  return declared?.follow ? declared : undefined;
}
function declaredMember(
  manifest: Pick<typeof manifestObject.Type, "services">,
  service: string,
  member: string,
) {
  const methods = manifest.services && own(manifest.services, service);
  return methods && own(methods, member);
}
const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** A settings page as quark.json declares it. A built package's reader
 * drops a key it doesn't name, for a package an older kit built; a source's
 * refuses one, as it refuses one in `window`. */
export const settingsPage = Schema.Struct({
  id,
  title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(80)),
}).mapFields(Struct.map(Schema.mutableKey));

/** A how-to on the Overview, as quark.json declares it, read as a settings
 * page is. */
export const guide = Schema.Struct({
  title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(60)),
  body: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(600)),
}).mapFields(Struct.map(Schema.mutableKey));

/** Its settings pages, each of `page`, in tab order. */
export const settingsPagesOf = <S extends Schema.Top>(page: S) =>
  Schema.optional(
    Schema.mutable(Schema.Array(page)).check(Schema.isMinLength(1)).check(Schema.isMaxLength(20)),
  );

/** Its guides, each of `each`: the caps keep it to a few short how-tos. */
export const guidesOf = <S extends Schema.Top>(each: S) =>
  Schema.optional(Schema.mutable(Schema.Array(each)).check(Schema.isMaxLength(5)));

/** The manifest's fields; `manifestSchema` adds the rules between them. */
export const manifestObject = Schema.Struct({
  id: quarkIdSchema,
  title: quarkTitleSchema,
  version: Schema.String.check(Schema.isMinCodePoints(1)),
  /** Each service the quark provides: per method, its input as JSON Schema,
   * checked before a call reaches the quark, and its own deadline. */
  services: Schema.optional(
    Schema.Record(
      Schema.String.check(Schema.isMinCodePoints(1)),
      Schema.mutableKey(
        Schema.Record(
          Schema.String.check(Schema.isMinCodePoints(1)),
          Schema.mutableKey(
            Schema.Struct({
              input: Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)),
              timeoutMs: Schema.optional(timeoutMs),
              /** The permission every call from outside the quark asks under. */
              permission: Schema.optional(idSchema),
              /** A state with an input, which a window follows and nothing
               * calls: its `input` is checked before a follow reaches the quark. */
              follow: Schema.optional(Schema.Literal(true)),
            }).mapFields(Struct.map(Schema.mutableKey)),
          ),
        ),
      ),
    ),
  ),
  /** Its public interfaces by address, each version with its members' fingerprints. */
  exports: Schema.optional(interfaces),
  /** What it uses of other quarks, each of which may be missing or off. */
  optionalDependencies: used,
  /** Its `defineQuark` declares a fork hook (`fork`): its agents'
   * conversations offer New chat from here. */
  forks: Schema.optional(Schema.Literal(true)),
  /** The kit its source is written for, required. A Matter whose kit is older
   * neither offers, installs nor builds it. */
  kit: kitVersionSchema.pipe(
    Schema.annotateKey({ messageMissingKey: `is missing. Add "kit": "${KIT}"` }),
  ),
  /** The kit that built the package, which one with interfaces records: of
   * two whose fingerprints of a member differ, the one built with the older
   * kit is built again. */
  builtWith: Schema.optional(kitVersionSchema),
  /** What the Matter that built the package records of it
   * (`packageRuntime`): a Matter whose own differs builds it again before it runs. */
  runtime: Schema.optional(
    Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(500)),
  ),
  /** Its native ESM backend. Absent: nothing of it runs, as for a
   * package of themes, skills, or of a UI alone. */
  backend: Schema.optional(
    Schema.Struct({ entry: relativeFile }).mapFields(Struct.map(Schema.mutableKey)),
  ),
  /** Its UI: its settings pages, its Controller and, with `window`, its windows.
   * Absent: a headless quark, with no window and no settings pages. */
  renderer: Schema.optional(relativeFile),
  styles: Schema.optional(Schema.mutable(Schema.Array(relativeFile))),
  /** How its windows open: their first size. A `title` it held before is dropped. */
  window: Schema.optional(
    stripObject(
      Schema.Struct({
        width: Schema.Int.check(Schema.isGreaterThanOrEqualTo(300)).check(
          Schema.isLessThanOrEqualTo(2400),
        ),
        height: Schema.Int.check(Schema.isGreaterThanOrEqualTo(200)).check(
          Schema.isLessThanOrEqualTo(1600),
        ),
      }).mapFields(Struct.map(Schema.mutableKey)),
    ),
  ),
  /** Its glyph, an SVG file in the package; every package has one. The
   * shell masks it with the text color. */
  icon: relativeFile.check(
    Schema.makeFilter((value) => value.endsWith(".svg"), {
      message: "The icon must be an SVG file",
    }),
  ),
  /** Its skills, each `skills/<name>/SKILL.md`, by name and when to use it,
   * as their front matter says: Matter lists them to agents (`matter_skill`). */
  skills: Schema.optional(
    Schema.mutable(
      Schema.Array(
        stripObject(
          Schema.Struct({
            name: Schema.String.check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).check(
              Schema.isMaxCodePoints(64),
            ),
            description: Schema.String.check(Schema.isMinCodePoints(1)).check(
              Schema.isMaxCodePoints(1024),
            ),
          }).mapFields(Struct.map(Schema.mutableKey)),
        ),
      ),
    ),
  ),
  /** The themes it brings, by name; each is `matter/themes/<name>/colors.toml`. */
  themes: Schema.optional(
    Schema.mutable(Schema.Array(idSchema))
      .check(Schema.isMinLength(1))
      .check(Schema.isMaxLength(50)),
  ),
  /** The backgrounds its UI draws, in the order the person's picker lists
   * them; each is `<id>/<name>` to Matter. */
  backgrounds: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({
          name: Schema.String.check(
            Schema.isPattern(VIEW_NAME, { message: "a background's name is a lowercase word" }),
          ),
          title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(40)),
        }).mapFields(Struct.map(Schema.mutableKey)),
      ),
    )
      .check(Schema.isMinLength(1))
      .check(Schema.isMaxLength(20)),
  ),
  /** The contract package it offers other quarks, `@matter/<id>`, whose files
   * are in `matter/contract/`. */
  contract: Schema.optional(Schema.String.check(Schema.isPattern(/^@matter\/[a-z][a-z0-9-]*$/))),
  /** The places its windows show, by view name, with their params as JSON
   * Schema; the build reads them from `ui/views.ts`. Absent: one, `main`. */
  views: Schema.optional(
    Schema.Record(
      Schema.String.check(Schema.isPattern(VIEW_NAME)),
      Schema.mutableKey(
        stripObject(
          Schema.Struct({
            title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(60)),
            params: Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)),
            /** The view the window's back arrow goes to from this one. */
            parent: Schema.optional(Schema.String.check(Schema.isPattern(VIEW_NAME))),
            /** An open of it goes to the window that shows it, at any params. */
            oneWindow: Schema.optional(Schema.Literal(true)),
          }).mapFields(Struct.map(Schema.mutableKey)),
        ),
      ),
    ),
  ),
  /** Its cards, by view name: drawn in the conversation under the calls of
   * the tools that name them. The build reads them from `ui/views.ts`. */
  cards: Schema.optional(
    Schema.Record(
      Schema.String.check(Schema.isPattern(VIEW_NAME)),
      Schema.mutableKey(
        Schema.Struct({
          title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(60)),
          /** It draws while its call runs, with no result yet. */
          running: Schema.optional(Schema.Literal(true)),
        }).mapFields(Struct.map(Schema.mutableKey)),
      ),
    ),
  ),
  /** The kinds of item it offers as gluons, by view name, with the place
   * that shows one. The build reads them from `ui/views.ts`. */
  gluons: Schema.optional(
    Schema.Record(
      Schema.String.check(Schema.isPattern(VIEW_NAME)),
      Schema.mutableKey(
        Schema.Struct({
          title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(60)),
          place: Schema.String.check(Schema.isPattern(VIEW_NAME)),
          /** The place's param that takes the item's ID. */
          param: Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)),
        }).mapFields(Struct.map(Schema.mutableKey)),
      ),
    ),
  ),
  /** Rows derived from defineQuark's settings, for Matter's settings UI. */
  settingRows: Schema.optional(
    Schema.mutable(
      Schema.Array(
        // A key it no longer names (a row's `advanced`, before) is dropped.
        stripObject(
          Schema.Struct({
            key: Schema.String,
            kind: Schema.Literals(["toggle", "select", "number", "text", "secret"]),
            title: Schema.String,
            help: Schema.String,
            synonyms: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
            default: Schema.optional(Schema.Union([Schema.Boolean, Schema.Finite, Schema.String])),
            options: Schema.optional(
              Schema.mutable(
                Schema.Array(
                  Schema.Struct({ value: Schema.String, label: Schema.String }).mapFields(
                    Struct.map(Schema.mutableKey),
                  ),
                ),
              ),
            ),
            min: Schema.optional(Schema.Finite),
            max: Schema.optional(Schema.Finite),
            step: Schema.optional(Schema.Finite),
            maxLength: Schema.optional(Schema.Finite),
            multiline: Schema.optional(Schema.Boolean),
            secret: Schema.optional(Schema.String),
            required: Schema.optional(
              Schema.Union([
                Schema.Literal(true),
                Schema.mutable(Schema.Array(id))
                  .check(Schema.isMinLength(1))
                  .check(Schema.isMaxLength(10)),
              ]),
            ),
          }).mapFields(Struct.map(Schema.mutableKey)),
        ),
      ),
    ),
  ),
  commands: Schema.optional(
    Schema.mutable(Schema.Array(manifestCommand)).check(
      Schema.isMaxLength(COMMAND_LIMITS.commands),
    ),
  ),
  /** Its settings pages in tab order, each drawn by the UI's component of its ID. */
  settingsPages: settingsPagesOf(stripObject(settingsPage)),
  /** One sentence on what the quark does, for people. */
  description: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(200)),
  /** The systems it runs on, when not every one Matter does: Matter
   * installs it nowhere else. */
  platforms: Schema.optional(
    Schema.mutable(Schema.Array(Schema.Literals(QUARK_PLATFORMS)))
      .check(Schema.isMinLength(1))
      .check(
        Schema.makeFilter((value) => new Set(value).size === value.length, {
          message: "Each platform is named once",
        }),
      ),
  ),
  // Text people read on the Overview; the caps keep it to a few short how-tos.
  guides: guidesOf(stripObject(guide)),
  /** What the quark lets agents do as the person once they allow it, read
   * from quark.json before any of its code runs (the install review lists
   * them). */
  permissions: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({
          id,
          title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(60)),
        }).mapFields(Struct.map(Schema.mutableKey)),
      ),
    )
      .check(Schema.isMinLength(1))
      .check(Schema.isMaxLength(10)),
  ),
  /** The secrets its backend keeps (`Secrets`), each by key or a family
   * by prefix, with what the person reads when an agent asks them for one
   * (`matter_secret_request`). Matter refuses a key the quark doesn't declare. */
  secrets: Schema.optional(
    Schema.mutable(Schema.Array(secretDeclaration))
      .check(Schema.isMinLength(1))
      .check(Schema.isMaxLength(50)),
  ),
  /** Files that travel with the package, each under its own name in `matter/files`:
   * paths in the quark's folder or its `node_modules`, as a library's own worker is. */
  files: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.String.check(
          Schema.isPattern(/^(?![\\/])(?!.*(^|\/)\.\.(\/|$))[^\\:]+$/, {
            message: "a path inside the quark's folder",
          }),
        ),
      ),
    )
      .check(Schema.isMinLength(1))
      .check(Schema.isMaxLength(50)),
  ),
  operations: Schema.mutable(
    Schema.Array(
      stripObject(
        Schema.Struct({
          ...toolFields,
          name: Schema.String.check(
            Schema.isPattern(/^[a-zA-Z][\w-]*$/, { message: `A tool name is ${TOOL_NAME_RULE}` }),
          ).check(
            Schema.isMaxCodePoints(TOOL_NAME_MAX, { message: `A tool name is ${TOOL_NAME_RULE}` }),
          ),
          /** A plain name for people, such as "Query Postgres". */
          title: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(60)),
          /** Declared intent, not a permission grant. Quark-owned workflows enforce
           * any confirmation and credential requirements before executing writes. */
          effect: Schema.Literals(["read", "write"]),
          /** The declared permission this operation asks under. */
          permission: Schema.optional(id),
          timeoutMs: Schema.optional(timeoutMs),
          /** The card its calls show in the conversation, one of the quark's `cards`. */
          card: Schema.optional(Schema.String.check(Schema.isPattern(VIEW_NAME))),
          /** Its calls are said in one line before they run (`tool.describes`):
           * Matter asks its quark's `describe` for a call it shows the person. */
          describes: Schema.optional(Schema.Literal(true)),
          /** Only agents this quark opened (and their helpers) see and may call
           * this tool (`tool.ownAgents`). */
          ownAgents: Schema.optional(Schema.Literal(true)),
          /** The pictures its calls attach are for the agent: a conversation
           * draws none of them under the call (`tool.picturesFor`). */
          picturesFor: Schema.optional(Schema.Literal("agent")),
          /** What it does, as an agent reads it to choose it: never nothing. */
          description: Schema.String.check(Schema.isMinCodePoints(1)),
          service: Schema.String.check(Schema.isMinCodePoints(1)),
          member: Schema.String.check(Schema.isMinCodePoints(1)),
        }).mapFields(Struct.map(Schema.mutableKey)),
      ),
    ),
  ),
}).mapFields(Struct.map(Schema.mutableKey));
/** A package's parts go together: settings pages and windows need the UI that
 * draws them, views the windows they are places in, and agent tools and
 * interfaces the backend that serves them. A package has a backend, a UI,
 * themes or skills, or any of them together. Its
 * tools carry its own prefix and ask only under permissions it declares, once
 * each; what it exports is in its own namespace, and what it uses in its
 * provider's. A build and an install refuse the same packages. */
/** What quark.json's own fields need of each other: one rule for a source
 * folder (`matter-quark check`) and a built package alike. */
export function fieldProblems(fields: {
  settingsPages?: readonly { id: string }[] | undefined;
  permissions?: readonly { id: string }[] | undefined;
  backgrounds?: readonly { name: string }[] | undefined;
  secrets?: readonly SecretDeclaration[] | undefined;
}): string[] {
  const repeat = (values: readonly string[] = []) => new Set(values).size !== values.length;
  return [
    ...(repeat(fields.settingsPages?.map(({ id }) => id))
      ? ["Each settings page has an ID of its own"]
      : []),
    ...(repeat(fields.permissions?.map(({ id }) => id))
      ? ["Each permission has an ID of its own"]
      : []),
    ...(repeat(fields.backgrounds?.map(({ name }) => name))
      ? ["Each background has a name of its own"]
      : []),
    ...secretProblems(fields.secrets ?? []),
  ];
}

/** Each secret is declared once: no key or prefix twice, and none under a prefix declared too. */
function secretProblems(secrets: readonly SecretDeclaration[]): string[] {
  const names = secrets.map(declaredName);
  const prefixes = secrets.flatMap((secret) => ("prefix" in secret ? [secret.prefix] : []));
  return [
    ...[...new Set(names.filter((name, index) => names.indexOf(name) !== index))].map(
      (name) => `The secret ${name} is declared twice`,
    ),
    ...names.flatMap((name) => {
      const under = prefixes.find((prefix) => prefix !== name && name.startsWith(prefix));
      return under ? [`The secret ${name} falls under the prefix ${under}: declare it once`] : [];
    }),
  ];
}

/** Whether a view's params, as JSON Schema, take a string in `param` and
 * need nothing else, so the item's ID alone opens it. */
function takesId(params: Record<string, unknown>, param: string): boolean {
  const { properties, required = [] } = params;
  if (params.type !== "object" || !properties || typeof properties !== "object") return false;
  const id = (properties as Record<string, unknown>)[param];
  return (
    typeof id === "object" &&
    id !== null &&
    (id as { type?: unknown }).type === "string" &&
    Array.isArray(required) &&
    required.every((name) => name === param)
  );
}

export const manifestSchema = stripObject(manifestObject).check(
  Schema.makeFilter((manifest) => {
    const problems: Schema.FilterIssue[] = [];
    const issue = (message: string) => problems.push({ path: [], issue: message });
    const prefix = toolPrefix(manifest.id);
    const unprefixed = manifest.operations
      .map(({ name }) => name)
      .filter((name) => !name.startsWith(prefix) || name.length === prefix.length);
    if (unprefixed.length)
      issue(
        `A quark's tools are named ${prefix}<verb>, and these aren't: ${unprefixed.map((name) => JSON.stringify(name)).join(", ")}`,
      );
    // A name is how an agent calls a tool: two with one name would leave one unreachable.
    const names = manifest.operations.map(({ name }) => name);
    const repeated = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))];
    if (repeated.length)
      issue(`Each tool has a name of its own, and these repeat: ${repeated.join(", ")}`);
    for (const problem of fieldProblems(manifest)) issue(problem);
    for (const { name, inputSchema } of manifest.operations) {
      const problem = toolSchemaProblem(inputSchema, "input");
      if (problem) issue(`${name}: ${problem}`);
    }
    const permissions = new Set(manifest.permissions?.map(({ id }) => id));
    for (const { name, permission } of manifest.operations)
      if (permission && !permissions.has(permission))
        issue(`${name} asks under ${permission}, a permission the quark doesn't declare`);
    for (const [service, methods] of Object.entries(manifest.services ?? {}))
      for (const [name, { permission }] of Object.entries(methods))
        if (permission && !permissions.has(permission))
          issue(
            `${service}.${name} asks under ${permission}, a permission the quark doesn't declare`,
          );
    // A tool served by a declared method asks under one permission, whichever names it.
    for (const { name, permission, service, member } of manifest.operations) {
      const method = declaredMethod(manifest, service, member)?.permission;
      if (permission && method && method !== permission)
        issue(`${name} asks under ${permission}, and the method it calls under ${method}`);
    }
    for (const service of Object.keys(manifest.exports ?? {}))
      if (!service.startsWith(`${manifest.id}.`))
        issue(`Its interfaces are named ${manifest.id}.<name>, and ${service} isn't`);
    for (const [provider, services] of Object.entries(manifest.optionalDependencies ?? {}))
      for (const service of Object.keys(services))
        if (!service.startsWith(`${provider}.`))
          issue(`What it uses from ${provider} is named ${provider}.<name>, and ${service} isn't`);
    if ((manifest.exports || manifest.optionalDependencies) && !manifest.builtWith)
      issue("A package with interfaces records the kit that built it, builtWith");
    if (manifest.secrets && !manifest.backend)
      issue("Secrets are kept by a backend, and it has none");
    if (!manifest.backend && !manifest.renderer && !manifest.themes && !manifest.skills?.length)
      issue("A quark has a backend, a UI, themes or skills");
    if (manifest.views && !manifest.window)
      issue("Views are places in its windows, and it has none");
    if (manifest.cards && !manifest.renderer) issue("Cards are drawn by a UI, and it has none");
    for (const { name, card, outputSchema } of manifest.operations) {
      if (card === undefined) continue;
      if (!manifest.cards?.[card])
        issue(`${name} shows the card ${card}, which isn't a card view of its ui/views.ts`);
      if (!outputSchema)
        issue(`${name} shows a card, which draws its structured result: give it an outputSchema`);
    }
    if (manifest.gluons && !manifest.backend)
      issue("Gluons are offered by a backend, which implements Gluons.of(kind), and it has none");
    // The button beside a held gluon opens its place with the item's ID, and nothing else.
    for (const [kind, { place, param }] of Object.entries(manifest.gluons ?? {})) {
      const params = manifest.views?.[place]?.params;
      if (!params) issue(`Gluon kind ${kind}'s place, ${place}, isn't a view of its window`);
      else if (!takesId(params, param))
        issue(
          `Gluon kind ${kind}'s place, ${place}, must take the item's ID as a string in ${param} and need no other param`,
        );
    }
    if (manifest.backgrounds && !manifest.renderer)
      issue("Backgrounds are drawn by a UI, and it has none");
    // The back arrow opens a parent with no params, so it must need none.
    for (const [name, { parent }] of Object.entries(manifest.views ?? {})) {
      const to = parent === undefined || parent === name ? undefined : manifest.views?.[parent];
      if (parent !== undefined && !to)
        issue(`View ${name}'s parent, ${parent}, isn't another of its views`);
      else if (to && Array.isArray(to.params.required) && to.params.required.length)
        issue(`View ${name}'s parent, ${parent}, needs params, and its back arrow gives none`);
    }
    // A window opens at a place: it means its views, and nothing else.
    if (manifest.window && !Object.keys(manifest.views ?? {}).length)
      issue("A window opens at its first view, and it has none: define its places in ui/views.ts");
    // Search, Matter's menu and a new window open it there with none.
    const [first, start] = Object.entries(manifest.views ?? {})[0] ?? [];
    if (first && Array.isArray(start?.params.required) && start.params.required.length)
      issue(
        `A new window opens at the first view, ${first}, with no params; make its params optional`,
      );
    if (!manifest.renderer && (manifest.settingsPages || manifest.window || manifest.styles))
      issue("Settings pages, windows and styles need a UI");
    if (manifest.contract && manifest.contract !== `@matter/${manifest.id}`)
      issue(`Its contract package is @matter/${manifest.id}`);
    if (
      !manifest.backend &&
      (manifest.operations.length || manifest.exports || manifest.optionalDependencies)
    )
      issue("Agent tools and interfaces need a backend");
    return problems;
  }),
);

/** Flat field diagnostics survive the build's existing coded failure boundary. */
export function parseManifest(raw: unknown): typeof manifestObject.Type {
  return decodeBuildSchema(manifestSchema, raw);
}
