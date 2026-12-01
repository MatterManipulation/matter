import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AgentEngine } from "../sdk/agents.ts";
import { makeFolder } from "./file.ts";
import { HomeFiles } from "./home-files.ts";
import { Transcript, transcriptFile } from "./transcript.ts";

/**
 * One conversation's files, in a folder of its own, Matter's agent's
 * (`<home>/agent/`) and each of a quark's agents' (`quark-agents.ts`) alike:
 * its one journal (`transcript.jsonl`, in transcript.ts's format), the engine
 * it runs on now (`engine.json`), and its session on each engine it ran on
 * (`session.<engine>.json`, in agent-sessions.ts's).
 */
export function conversationFiles(folder: string) {
  return {
    folder,
    journal: join(folder, "transcript.jsonl"),
    engine: join(folder, "engine.json"),
    session: (engine: AgentEngine) => join(folder, `session.${engine}.json`),
  };
}
export type ConversationFiles = ReturnType<typeof conversationFiles>;

/** Matter's agent's conversation. */
export const matterConversation = (home: string) => conversationFiles(join(home, "agent"));

/** Matter's workshop, the folder Matter's agent works in (`installer/workshop.ts`). */
export const workshopOf = (home: string) => join(home, "workshop");

const engineSchema = Schema.Struct({ engine: AgentEngine });

/** The engine it runs on now: none recorded until one is picked, for
 * Matter's agent by the person and for a quark's agent by a move from the
 * engine it was made on. */
export const loadEngine = Effect.fn("loadEngine")((files: ConversationFiles) =>
  HomeFiles.use((home) =>
    Effect.map(
      home.readFile(files.engine, engineSchema),
      (read): AgentEngine | undefined => read?.engine,
    ),
  ),
);

export const saveEngine = Effect.fn("saveEngine")((files: ConversationFiles, engine: AgentEngine) =>
  HomeFiles.use((home) => home.writeFile(files.engine, engineSchema, { engine })),
);

/** The conversation's journal, its folder made first. */
export const openJournal = Effect.fn("openJournal")(function* (files: ConversationFiles) {
  yield* makeFolder(files.folder);
  return yield* Transcript.open(transcriptFile(files.journal));
});
