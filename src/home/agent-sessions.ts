import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type AgentEngine, carriedMode } from "../sdk/agents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { ENGINE_SESSION_ID_LIMIT } from "../sdk/engine-session-id.ts";
import { problemText } from "../sdk/errors.ts";
import type { ConversationFiles } from "./conversation-files.ts";
import { type AdvertisedOptions, advertisedSchema } from "./engine-options.ts";
import { checked, STRICT, type StoredFailure, text } from "./file.ts";
import { HomeFiles } from "./home-files.ts";

/** Where a conversation's engine session comes from as it next opens: a new
 * one; the engine's own, saved as it is sent its first prompt, to resume; or
 * a fork not opened yet, made as it first opens (`compactFirst`: Fork with a
 * summary, which compacts before it takes any message). */
const originSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("fresh") }),
  Schema.Struct({
    kind: Schema.Literal("resume"),
    session: text(ENGINE_SESSION_ID_LIMIT),
  }),
  Schema.Struct({
    kind: Schema.Literal("fork"),
    session: text(ENGINE_SESSION_ID_LIMIT),
    at: text(512),
    folder: Schema.optional(text(4096)),
    ephemeral: Schema.optional(Schema.Literal(true)),
    compactFirst: Schema.optional(Schema.Literal(true)),
  }),
]);
type SessionOrigin = typeof originSchema.Type;

export interface SessionFile {
  origin: SessionOrigin;
  choices: Record<string, string>;
  mode?: string;
  /** The mode the person had when they chose plan mode: Implement returns to it. */
  beforePlan?: string;
  seen?: string | null;
  /** The digest of the instructions the session was last told. */
  told?: string;
  advertised?: AdvertisedOptions;
}

const formatSchema = Schema.Struct({
  /** Where this engine's session comes from as it next opens: fresh, resumed
   * from an existing engine session, or forked at a checkpoint on first open. */
  origin: originSchema,
  /** Switcher values as the person chose them, by option id, exactly. */
  choices: Schema.Record(Schema.String, Schema.String),
  /** The permission mode the person picked; until they pick one, each
   * connect starts on how they chose agents work (`agent/settings.json`). */
  mode: Schema.optional(text(256)),
  /** The mode the person had as they chose plan mode, which Implement
   * returns to; absent when they had none of their own. */
  beforePlan: Schema.optional(text(256)),
  /** The last entry of the conversation this engine's session has, null for
   * none, as a new session has: written when a turn of its own ends and when
   * another engine takes over, so it catches up on what came after, but
   * never past what it has yet to read. */
  seen: Schema.optional(Schema.NullOr(text(256))),
  /** The sha256 of the instructions the session was last told, absent for
   * none: a quark's agent hears its instructions again whenever they differ. */
  told: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  advertised: Schema.optional(advertisedSchema),
}).check(
  Schema.makeFilter(
    (file) =>
      file.origin.kind !== "resume" ||
      file.seen !== undefined ||
      "A session must say what of the conversation it has seen",
  ),
);
type Format = typeof formatSchema.Type;

const EMPTY: Format = { origin: { kind: "fresh" }, choices: {} };

const cloneOrigin = (origin: SessionOrigin): SessionOrigin =>
  origin.kind === "fresh"
    ? { kind: "fresh" }
    : origin.kind === "resume"
      ? { kind: "resume", session: origin.session }
      : {
          kind: "fork",
          session: origin.session,
          at: origin.at,
          ...(origin.folder !== undefined ? { folder: origin.folder } : {}),
          ...(origin.ephemeral ? { ephemeral: true as const } : {}),
          ...(origin.compactFirst ? { compactFirst: true as const } : {}),
        };

const normalize = (value: SessionFile): Format => ({
  origin: cloneOrigin(value.origin),
  choices: { ...value.choices },
  ...(value.mode !== undefined ? { mode: value.mode } : {}),
  ...(value.beforePlan !== undefined ? { beforePlan: value.beforePlan } : {}),
  ...(value.seen !== undefined ? { seen: value.seen } : {}),
  ...(value.told !== undefined ? { told: value.told } : {}),
  ...(value.advertised !== undefined ? { advertised: value.advertised } : {}),
});

export const loadSession = Effect.fn("loadSession")((path: string) =>
  HomeFiles.use((files) =>
    Effect.map(files.readFile(path, formatSchema), (read) => normalize(read ?? EMPTY)),
  ),
);
/** Writes a session file whole, for the one that makes it. Whoever changes
 * it after uses `changeSession`. */
export const saveSession = Effect.fn("saveSession")((path: string, value: SessionFile) =>
  HomeFiles.use((files) => files.writeFile(path, formatSchema, normalize(value))),
);
/** Changes a session file, which its engine session and others change too:
 * `change` gets the file as it is when its turn comes, its answer is written
 * in that same turn and answered, so a mode the person just restricted is
 * never written back by a change that read the file before. A change that
 * throws a coded failure (`SessionInvalid`) fails with it and writes nothing. */
export const changeSession: (
  path: string,
  change: (now: SessionFile) => SessionFile,
) => Effect.Effect<SessionFile, StoredFailure, HomeFiles> = Effect.fn("changeSession")(
  (path: string, change: (now: SessionFile) => SessionFile) =>
    HomeFiles.use((files) =>
      files.changeFile(path, formatSchema, EMPTY, (now) => {
        const before = normalize(now);
        return Effect.map(
          checked(() => change(before)),
          (after) => (after === before ? now : normalize(after)),
        );
      }),
    ).pipe(Effect.map(normalize)),
);

/** A conversation moves from one engine's session to another's: the one it
 * moves to gets exactly the mode carried from the one it leaves
 * (`carriedMode`), none included, so coming back to an engine never brings
 * back a freer mode it had there. */
export const carryMode: (
  files: ConversationFiles,
  from: AgentEngine,
  to: AgentEngine,
) => Effect.Effect<void, StoredFailure, HomeFiles> = Effect.fn("carryMode")(function* (
  files: ConversationFiles,
  from: AgentEngine,
  to: AgentEngine,
) {
  const left = yield* loadSession(files.session(from));
  const carried = carriedMode(from, left.mode, to);
  const beforePlan = carriedMode(from, left.beforePlan, to);
  yield* changeSession(
    files.session(to),
    ({ mode: _mode, beforePlan: _beforePlan, ...target }) => ({
      ...target,
      ...(carried === undefined ? {} : { mode: carried }),
      ...(beforePlan === undefined ? {} : { beforePlan }),
    }),
  );
});

/** A choice of `option` for a conversation's session on `engine`, saved
 * for when it next connects there, as a choice made before its first. */
export const saveChoice = (
  files: ConversationFiles,
  engine: AgentEngine,
  option: string,
  value: string,
): Effect.Effect<void, StoredFailure, HomeFiles> =>
  Effect.asVoid(
    changeSession(files.session(engine), (file) => ({
      ...file,
      choices: { ...file.choices, [option]: value },
    })),
  );

/** A session's value that doesn't fit its file's format: a choice too long, say. */
export class SessionInvalid extends matterFailure<SessionInvalid>()("AGENT_SESSION_INVALID", {
  fields: { report: Schema.String },
  message: "Matter couldn't save that choice.",
  guidance: "Choose it again.",
}) {}

export function validateSession(value: SessionFile): SessionFile {
  try {
    return normalize(Schema.decodeUnknownSync(formatSchema)(normalize(value), STRICT));
  } catch (error) {
    throw new SessionInvalid({ report: problemText(error) });
  }
}
