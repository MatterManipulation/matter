import { randomBytes } from "node:crypto";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type AgentDescriptor, AgentEngine, type AgentKey, agentKeySchema } from "../sdk/agents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { agentRecordIdSchema } from "../sdk/conversations-schema.ts";
import { problemText } from "../sdk/errors.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { installationSchema } from "../sdk/quark-id.ts";
import { conversationFiles, loadEngine } from "./conversation-files.ts";
import {
  characters,
  checked,
  makeFolder,
  namesIn,
  removeFolder,
  STRICT,
  type StoredFailure,
  text,
} from "./file.ts";
import { HomeFiles } from "./home-files.ts";

/**
 * The agents a quark's installation runs, each under a key the quark chose:
 * `<home>/agent/quarks/<installation>/<key>/` holds its record (`agent.json`:
 * its own ID and its descriptor) beside its conversation's files
 * (`conversation-files.ts`), whose engine is the one it was made on until it
 * first moves. The installation and the key name an agent, so a reinstall,
 * another installation, starts with none; the record's ID tells one life of a
 * key from the next.
 */

/** Read trimmed, as an agent's own words may come padded. */
const trimmed = (most: number) => Schema.Trim.check(characters(most));
const fields = {
  name: trimmed(64),
  engine: AgentEngine,
  folder: text(4_096),
  choices: Schema.optional(Schema.Record(text(256), text(512))),
  instructions: Schema.optional(text(QUARK_LIMITS.agentResultBytes)),
  place: Schema.optional(trimmed(120)),
  access: Schema.optional(Schema.Literal("read")),
};
const formatSchema = Schema.Struct(fields);
type Format = typeof formatSchema.Type;
const toFormat = (value: AgentDescriptor): Format => ({
  name: value.name,
  engine: value.engine,
  folder: value.folder,
  ...(value.choices ? { choices: value.choices } : {}),
  ...(value.instructions ? { instructions: value.instructions } : {}),
  ...(value.place ? { place: value.place } : {}),
  ...(value.access ? { access: value.access } : {}),
});
const fromFormat = (value: Format): AgentDescriptor => ({ ...value });

/** `agent.json`: the record's ID and its descriptor. */
const recordSchema = Schema.Struct({ ...fields, id: agentRecordIdSchema });
/** A new record's ID. */
export const newAgentRecordId = () => randomBytes(16).toString("hex");

class AgentDescriptorInvalid extends matterFailure<AgentDescriptorInvalid>()(
  "AGENT_DESCRIPTOR_INVALID",
  {
    fields: { reason: Schema.String },
    unsent: ["reason"],
    message: "Matter couldn't save this agent's setup.",
    guidance: "Ask your agent to check the request.",
    agentGuidance: ({ reason }) =>
      `Give it a name, an engine and a folder within the limits.\nThis agent can't be kept: ${reason}.`,
  },
) {}
class InstallationInvalid extends matterFailure<InstallationInvalid>()("INSTALLATION_INVALID", {
  fields: { installation: Schema.String },
  message: "The quark's saved identity isn't valid.",
  agentGuidance: ({ installation }) => `${installation} isn't an installation.`,
}) {}
class AgentKeyInvalid extends matterFailure<AgentKeyInvalid>()("AGENT_KEY_INVALID", {
  fields: { key: Schema.String },
  message: "The agent's saved identity isn't valid.",
  guidance: "Ask your agent to fix this agent's saved identity.",
  agentGuidance: ({ key }) =>
    `Use a key of lowercase letters, digits and dashes, 128 at most.\n${key} isn't an agent key.`,
}) {}

/** A descriptor as the format takes it, or a coded refusal saying why not. */
export function validDescriptor(value: AgentDescriptor): AgentDescriptor {
  try {
    return fromFormat(Schema.decodeUnknownSync(formatSchema)(toFormat(value), STRICT));
  } catch (error) {
    throw new AgentDescriptorInvalid({ reason: problemText(error) });
  }
}

const root = (home: string) => join(home, "agent", "quarks");
/** Names reach paths only once they pass: neither can climb out of its folder. */
function checkInstallation(installation: string) {
  if (!Schema.is(installationSchema)(installation)) throw new InstallationInvalid({ installation });
}
function checkKey(key: string) {
  if (!Schema.is(agentKeySchema)(key)) throw new AgentKeyInvalid({ key });
}

/** An agent's own folder: its record, and its conversation's files. */
export function agentFiles(home: string, installation: string, key: AgentKey) {
  checkInstallation(installation);
  checkKey(key);
  const files = conversationFiles(join(root(home), installation, key));
  return { ...files, descriptor: join(files.folder, "agent.json") };
}

export const loadDescriptor = Effect.fn("loadDescriptor")(function* (
  home: string,
  installation: string,
  key: AgentKey,
) {
  return (yield* loadRecord(home, installation, key))?.descriptor;
});

/** The agent's record: its own ID and its descriptor. */
export const loadRecord = Effect.fn("loadRecord")(function* (
  home: string,
  installation: string,
  key: AgentKey,
) {
  const files = yield* HomeFiles;
  const { descriptor: file } = yield* checked(() => agentFiles(home, installation, key));
  const found = yield* files.readFile(file, recordSchema);
  if (!found) return undefined;
  const { id, ...descriptor } = found;
  return { id, descriptor: fromFormat(descriptor) };
});

/** Writes the descriptor under the record's ID, which never changes for the record. */
export const saveDescriptor: (
  home: string,
  installation: string,
  key: AgentKey,
  value: AgentDescriptor,
  id: string,
) => Effect.Effect<void, StoredFailure, HomeFiles> = Effect.fn("saveDescriptor")(function* (
  home: string,
  installation: string,
  key: AgentKey,
  value: AgentDescriptor,
  id: string,
) {
  const files = yield* checked(() => agentFiles(home, installation, key));
  yield* makeFolder(files.folder);
  yield* HomeFiles.use((home) =>
    home.writeFile(files.descriptor, recordSchema, { id, ...toFormat(value) }),
  );
});

/** Every agent `installation` has recorded, by key. A folder whose
 * descriptor can't be read fails the listing, naming the file. */
export const listAgents = Effect.fn("listAgents")(function* (home: string, installation: string) {
  yield* checked(() => checkInstallation(installation));
  const keys = yield* namesIn(join(root(home), installation));
  const agents: { key: AgentKey; descriptor: AgentDescriptor; engine: AgentEngine }[] = [];
  for (const key of keys.sort()) {
    if (!Schema.is(agentKeySchema)(key)) continue;
    const descriptor = yield* loadDescriptor(home, installation, key);
    // The engine it runs on now: the one it moved to, else the one it was made on.
    if (descriptor)
      agents.push({
        key,
        descriptor,
        engine: (yield* loadEngine(agentFiles(home, installation, key))) ?? descriptor.engine,
      });
  }
  return agents;
});

export const deleteAgent = (home: string, installation: string, key: AgentKey) =>
  Effect.flatMap(
    checked(() => agentFiles(home, installation, key)),
    (files) => removeFolder(files.folder),
  );

/** The installations that have agents recorded. */
export const recordedInstallations = (home: string) =>
  Effect.map(namesIn(root(home)), (held) =>
    held.filter((name) => Schema.is(installationSchema)(name)),
  );

export const deleteInstallation = (home: string, installation: string) =>
  Effect.andThen(
    checked(() => checkInstallation(installation)),
    removeFolder(join(root(home), installation)),
  );
