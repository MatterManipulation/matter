import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import type { AgentDescriptor } from "../sdk/agents.ts";
import { problemText } from "../sdk/errors.ts";
import { MATTER_INSTRUCTIONS } from "../sdk/matter-instructions.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { attachmentBlocks, UnreadableAttachment } from "./attachment-blocks.ts";
import type { SessionDeps } from "./engine-session.ts";
import type { EngineId } from "./engines.ts";
import type { QuarkAgentOwner } from "./quark-sessions.ts";

/** The engine's content blocks for attachments Matter kept, by their records:
 * Matter's agent's and every quark agent's read the same copies. */
export function keptAttachments(home: string): SessionDeps["attach"] {
  return (attachments, images, files) =>
    attachmentBlocks(attachments, {
      images,
      files,
      folder: join(home, "agent", "attachments"),
      read: (path) =>
        Effect.tryPromise({
          try: () => readFile(path),
          catch: (error) => new UnreadableAttachment({ report: `${path}: ${problemText(error)}` }),
        }),
      present: (path) =>
        Effect.tryPromise({ try: () => access(path), catch: () => false as const }).pipe(
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        ),
    });
}

/** Matter's instructions as an engine hears them from its endpoint, told a
 * conversation taken up again in the host's own voice, as its catch-up is,
 * so the engine reads them as context, not as words that might be injected. */
const ANNOUNCED = `Matter's current instructions:\n\n${MATTER_INSTRUCTIONS}`;

/** `ANNOUNCED` on `engine`. An OpenCode conversation begun when it was listed
 * the quarks' tools calls them as it did, and OpenCode refuses each. */
export const announcedOn = (engine: EngineId) =>
  engine === "opencode"
    ? `${ANNOUNCED}\n\nThe quarks' tools are no longer among yours: what was \`matter_<quark>_<operation>\` is now \`${MATTER_TOOLS.quarkCall}\` with that quark and operation.`
    : ANNOUNCED;

/** What a quark's agent is told before anything else in every new session,
 * in the host's own voice: who set it up, its name, and what the quark says
 * it is for. */
export function instructionsOf(owner: QuarkAgentOwner, descriptor: AgentDescriptor): string {
  const said = descriptor.instructions
    ? ` Its instructions for you:\n\n${descriptor.instructions}`
    : "";
  return `Matter: ${owner.quark.title} set you up as ${descriptor.name}, working in ${descriptor.folder}.${said}`;
}

export function stackOf(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
