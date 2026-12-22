import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  itemVersionSchema,
  sha256HexSchema,
  syncedSettingSchema,
} from "../contract/synced-items.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { Home } from "./home.ts";
import { HomeFiles, opened } from "./home-files.ts";

const FILE = "skills-sync.json";

/** Stored metadata for one tracked skill in `<home>/skills-sync.json`.
 * Present skills keep their byte hash, version, POSIX executable relative
 * paths (preserved untouched on Windows), and a stat digest so unchanged
 * folders skip reading file bytes. Removed skills keep a tombstone (`hash: null`). */
const storedSkillSchema = Schema.Union([
  Schema.Struct({
    hash: sha256HexSchema,
    version: itemVersionSchema,
    exec: Schema.optional(Schema.Array(Schema.String)),
    stat: Schema.optional(sha256HexSchema),
    /** The last scan left this copy local. Its removal must stay local too. */
    held: Schema.optional(Schema.Literal(true)),
  }),
  Schema.Struct({
    hash: Schema.Null,
    version: itemVersionSchema,
  }),
]);
export type StoredSkill = typeof storedSkillSchema.Type;

const skillsSyncRecordSchema = Schema.Struct({
  setting: Schema.optional(syncedSettingSchema),
  items: Schema.Record(Schema.String, storedSkillSchema),
});
export type SkillsSyncRecord = typeof skillsSyncRecordSchema.Type;

const EMPTY_SKILLS_SYNC: SkillsSyncRecord = { items: {} };

/** `skills-sync.json` couldn't be read as Matter started: sharing pauses,
 * nothing in `~/.agents/skills` is touched, and nothing overwrites the file. */
export class SkillsSyncUnreadable extends matterFailure<SkillsSyncUnreadable>()(
  "SKILLS_SYNC_UNREADABLE",
  {
    fields: { home: Schema.String },
    message: "Matter can't read its skill-sharing record, so sharing is paused.",
    guidance:
      "Quit Matter, delete skills-sync.json from Matter's folder, then turn sharing on again.",
    agentGuidance: ({ home }) =>
      `skills-sync.json, in ${home}, can only be edited or removed with Matter stopped: tell the person.`,
  },
) {}

/** Opens `<home>/skills-sync.json`: missing means off with no tracked skills;
 * unreadable pauses sync without overwriting. */
export const openSkillsSync = Effect.flatMap(Home, ({ path }) =>
  opened(
    FILE,
    skillsSyncRecordSchema,
    EMPTY_SKILLS_SYNC,
    () => new SkillsSyncUnreadable({ home: path }),
  ),
);

/** Writes `<home>/skills-sync.json` whole and atomically through `HomeFiles`. */
export const writeSkillsSync = (record: SkillsSyncRecord) =>
  HomeFiles.use((files) => files.write(FILE, skillsSyncRecordSchema, record));
