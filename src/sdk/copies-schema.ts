import * as Schema from "effect/Schema";
import { agentKeySchema } from "./agents.ts";
import { helperIdSchema } from "./conversations-schema.ts";
import { DISK_PATH } from "./disk.ts";

// What crosses Matter's `Copies` hook (`backend/services.ts`), and what a
// helper's record keeps of its copy.

const words = (max: number) => Schema.String.check(Schema.isBetweenCodePoints(1, max));
/** A copy's ID, the quark's own. */
const copyIdSchema = words(128);
const folderSchema = Schema.String.check(
  Schema.isMaxCodePoints(4_096),
  Schema.isPattern(DISK_PATH),
);
/** What the copy reads as on the subagent's row: its branch. */
const labelSchema = words(256);
/** The most one text an agent is told of a copy holds. */
const TOLD_MAX = 8_000;

export const copyAskFields = {
  /** The key of the quark's agent whose tree the subagent is in. */
  agent: agentKeySchema,
  helper: helperIdSchema,
  /** The copy the subagent's starter works in; none, the agent's own folder. */
  starter: Schema.optionalKey(copyIdSchema),
  /** The subagent's name, for its branch. */
  name: words(200),
};
export type CopyAsk = Schema.Struct<typeof copyAskFields>["Type"];

export const copyPlanSchema = Schema.Struct({
  copy: copyIdSchema,
  folder: folderSchema,
  label: labelSchema,
  told: words(TOLD_MAX),
});
export type CopyPlan = typeof copyPlanSchema.Type;

/** The copy a helper works in, as its record keeps it. */
export const helperCopySchema = Schema.Struct({
  id: copyIdSchema,
  folder: folderSchema,
  label: labelSchema,
});

export const copyOpenFields = { copy: copyIdSchema };
export const copyOpenedSchema = Schema.Struct({ instructions: words(TOLD_MAX) });
export type CopyOpened = typeof copyOpenedSchema.Type;
