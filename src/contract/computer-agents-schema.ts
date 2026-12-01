import * as Schema from "effect/Schema";
import { HELPER_ACCESS } from "../home/helpers.ts";
import { SUBAGENT_LINE_LIMIT } from "../home/transcript-schema.ts";
import { AgentEngine } from "../sdk/agents.ts";
import { conversationAddressSchema, helperIdSchema } from "../sdk/conversations-schema.ts";
import { DISK_PATH } from "../sdk/disk.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import {
  COMPUTER_IMAGE_MAX_BYTES,
  COMPUTER_IMAGE_MIMES,
  FOLLOW_WAIT_MAX_MS,
  FOLLOWED_MAX,
  HELPER_GONE,
  MESSAGE_MAX,
  PLAIN_TOOLS,
  TOLD_MAX,
  TREE_TOOLS,
} from "./computer-agents.ts";

// The two requests of `computer-agents.ts` and their answers: every field
// bounded, decoded strictly on both sides.

const words = (most: number) =>
  Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(most));

/** The build of Matter the asker runs, as `GET /computer` says it: Y
 * answers 409 to any other. */
const build = words(256);

/** An access as a helper's start names it (`read`, `asks`, `decides`,
 * `own`), narrowest first. */
const access = Schema.Literals(HELPER_ACCESS);

/** The most a helper X started may run in, read from its starter's own mode
 * as it is sent. `run` is when X's run began and `at` counts the changes it
 * read in it, so Y tells the later of two, whichever arrives first. */
const boundSchema = Schema.Struct({
  access,
  run: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type Bound = typeof boundSchema.Type;

/** The ID of what was told, unique among one helper's and the same each
 * time Y answers it, so X tells each once by it; and of a standing, the same
 * while it is. Opaque to X. */
const toldId = words(128);

/**
 * Where a helper X starts here comes from, which Y keeps with it: X's
 * conversation and the call that started it there, X's own ID for it (Y
 * starts it under that ID, so the same start asked again finds the same
 * helper), the most it may run in as X's tree stands now, and the folder it
 * works in here (left out: where this computer's Matter conversation works).
 */
export const helperOriginSchema = Schema.Struct({
  conversation: conversationAddressSchema,
  call: words(256),
  helper: helperIdSchema,
  bound: boundSchema,
  folder: Schema.optionalKey(words(4_096).check(Schema.isPattern(DISK_PATH))),
});
export type HelperOrigin = typeof helperOriginSchema.Type;

/** How long a read of a task may be held while it hasn't ended. */
const waitMs = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: FOLLOW_WAIT_MAX_MS }));

/**
 * One call of one tool here, with the tool's own input as the endpoint takes
 * it (its schema decodes it). A start carries its origin; the tools that act
 * in a tree name it by `helper`, X's ID for the helper it started, which is
 * the tree's root: they reach that tree and nothing else. A message carries
 * the bound Y applies before it runs. `matter_task` is
 * answered once its task has ended or `waitMs` is over, whichever is first.
 * The plain tools need nothing more.
 */
export const computerToolAskedSchema = Schema.Union([
  Schema.Struct({ build, tool: Schema.Literals(PLAIN_TOOLS), input: Schema.Unknown }),
  Schema.Struct({ build, tool: Schema.Literal(MATTER_TOOLS.task), input: Schema.Unknown, waitMs }),
  Schema.Struct({
    build,
    tool: Schema.Literal(MATTER_TOOLS.subagentStart),
    input: Schema.Unknown,
    origin: helperOriginSchema,
  }),
  Schema.Struct({
    build,
    tool: Schema.Literal(MATTER_TOOLS.subagentSend),
    input: Schema.Unknown,
    helper: helperIdSchema,
    bound: boundSchema,
  }),
  Schema.Struct({
    build,
    tool: Schema.Literals(TREE_TOOLS),
    input: Schema.Unknown,
    helper: helperIdSchema,
  }),
]);
export type ComputerToolAsked = typeof computerToolAskedSchema.Type;

/** The tool's answer as the endpoint gives it to an agent: its text or image
 * parts (bounded by `COMPUTER_IMAGE_MAX_BYTES` and `QUARK_LIMITS.images`), and
 * `isError` when it failed. A coded failure is the text of its envelope, as
 * `codedResult` makes it, which X hands its agent unchanged. `task`: the call
 * goes on here as this task, of the asker's, `waiting` for the person or
 * `running`; its text is how it stands, and `matter_task` reads its end. */
/** X's half decodes it (`links-x`). @public */
export const computerToolAnswerSchema = Schema.Struct({
  content: Schema.Array(
    Schema.Union([
      Schema.Struct({
        type: Schema.Literal("text"),
        text: Schema.String.check(Schema.isMaxCodePoints(MESSAGE_MAX)),
      }),
      Schema.Struct({
        type: Schema.Literal("image"),
        mimeType: Schema.Literals(COMPUTER_IMAGE_MIMES),
        data: Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(COMPUTER_IMAGE_MAX_BYTES),
        ),
      }),
    ]),
  )
    .check(Schema.isMinLength(1), Schema.isMaxLength(16))
    .check(
      Schema.makeFilter((parts) => {
        let images = 0;
        let bytes = 0;
        for (const part of parts) {
          if (part.type !== "image") continue;
          images += 1;
          bytes += part.data.length;
        }
        return images <= QUARK_LIMITS.images && bytes <= COMPUTER_IMAGE_MAX_BYTES;
      }),
    ),
  isError: Schema.optionalKey(Schema.Literal(true)),
  task: Schema.optionalKey(
    Schema.Struct({ id: words(64), status: Schema.Literals(["running", "waiting"]) }),
  ),
});
export type ComputerToolAnswer = typeof computerToolAnswerSchema.Type;

/**
 * What X holds of one helper it started here: the most it may run in as X's
 * tree stands now, the last of what it was told that X has taken (none
 * before the first), where it stands as X last applied it (`seen`, the
 * standing's `id`, or `HELPER_GONE`; none before the first), and whether
 * Stop was asked of it there.
 */
const followedHelperSchema = Schema.Struct({
  helper: helperIdSchema,
  bound: boundSchema,
  taken: Schema.optionalKey(toldId),
  seen: Schema.optionalKey(toldId),
  stop: Schema.Boolean,
});
export type FollowedHelper = typeof followedHelperSchema.Type;

/**
 * X's truth for every helper it holds open here, and how long Y may hold the
 * answer while nothing differs. Y applies it first: a narrower bound before
 * anything further of that tree runs, Stop where it is asked, and a tree
 * whose helper X no longer names is closed (stopped, its asks ended): X
 * names a helper from before it asks its start, and a `gone` for it ends it
 * on X only once its start has answered there. Then Y answers each helper
 * that differs from what X holds (where it stands, or anything told X hasn't
 * taken), at once when one does, else when something changes or `waitMs`
 * ends, with none. Answering consumes nothing: asked again with the same
 * `taken` and `seen`, the same answer comes.
 */
export const computerHelpersAskedSchema = Schema.Struct({
  build,
  helpers: Schema.Array(followedHelperSchema).check(Schema.isMaxLength(FOLLOWED_MAX)),
  waitMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: FOLLOW_WAIT_MAX_MS })),
});
export type ComputerHelpersAsked = typeof computerHelpersAskedSchema.Type;

/** Matter's message to the agent that started the helper, as Y would have
 * told it to a starter here: its words and the data they bring. */
const message = Schema.Struct({
  text: words(MESSAGE_MAX),
  data: Schema.optionalKey(words(MESSAGE_MAX)),
});

const line = words(SUBAGENT_LINE_LIMIT);

/** How a helper's work ended. */
const ending = Schema.Literals(["done", "failed", "stopped"]);

/**
 * Where a helper stands here now, state rather than news: X writes its row
 * from it whenever it differs from the row, so the same standing applied
 * twice changes nothing.
 * - `id`: the same while the rest is, which X echoes as `seen`.
 * - `settled`: its work ended, and how; none while it works. Only a
 *   standing that says it works again (a message reopened it) makes a row
 *   that ended run.
 * - `waits`: it works, its own turn doing nothing while what it started goes on.
 * - `startedAt`: when its current work began, by this computer's clock as
 *   `endedAt` is.
 * - `runs`: what it runs on, once its engine said.
 * - `asks`: what waits on the person for its tree here: how many approvals,
 *   and each question by the ID its starter's agent answers it by
 *   (`matter_subagent_answer`), which routes that answer here; whether one
 *   still waits is Y's to say as it is answered.
 */
const helperStandingSchema = Schema.Struct({
  id: toldId,
  settled: Schema.optionalKey(
    Schema.Struct({
      state: ending,
      endedAt: Schema.optionalKey(Schema.Number.check(Schema.isFinite())),
      summary: Schema.optionalKey(line),
      report: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(MESSAGE_MAX))),
    }),
  ),
  waits: Schema.optionalKey(Schema.Literal(true)),
  startedAt: Schema.optionalKey(Schema.Number.check(Schema.isFinite())),
  runs: Schema.optionalKey(
    Schema.Struct({
      engine: AgentEngine,
      model: Schema.optionalKey(words(256)),
      effort: Schema.optionalKey(words(256)),
      access: Schema.optionalKey(words(256)),
    }),
  ),
  asks: Schema.Struct({
    approvals: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 })),
    questions: Schema.Array(words(128)).check(Schema.isMaxLength(1_000)),
  }),
});
export type HelperStanding = typeof helperStandingSchema.Type;

/**
 * One thing Matter told the agent that started the helper, in order, each
 * once by its `id`: a question of its own that agent may answer, or an end
 * of the work it gave it, with how it ended and the line its row reads (the
 * answer's first line, or the failure's reason), where it has one. Kept
 * here until X takes it.
 */
export const helperToldSchema = Schema.Union([
  Schema.Struct({ id: toldId, kind: Schema.Literal("question"), message }),
  Schema.Struct({
    id: toldId,
    kind: Schema.Literal("ended"),
    state: ending,
    waits: Schema.optionalKey(Schema.Literal(true)),
    endedAt: Schema.optionalKey(Schema.Number.check(Schema.isFinite())),
    line: Schema.optionalKey(line),
    message,
  }),
]);
export type HelperTold = typeof helperToldSchema.Type;

/** Each helper X named that differs from what X holds: where it stands, or
 * `HELPER_GONE` when Y has no such helper (never started here, or no longer
 * kept), and what was told after what X took, oldest first; the rest, past
 * `TOLD_MAX`, come in the next answer. No helper listed: nothing differs. */
export const computerHelpersAnswerSchema = Schema.Struct({
  helpers: Schema.Array(
    Schema.Struct({
      helper: helperIdSchema,
      standing: Schema.Union([helperStandingSchema, Schema.Literal(HELPER_GONE)]),
      told: Schema.Array(helperToldSchema).check(Schema.isMaxLength(TOLD_MAX)),
    }),
  ).check(Schema.isMaxLength(FOLLOWED_MAX)),
});
export type ComputerHelpersAnswer = typeof computerHelpersAnswerSchema.Type;
