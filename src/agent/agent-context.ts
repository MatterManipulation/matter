import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import type { AgentDescriptor } from "../sdk/agents.ts";
import { problemText } from "../sdk/errors.ts";
import { MATTER_INSTRUCTIONS, MATTER_TOLD } from "../sdk/matter-instructions.ts";
import { attachmentBlocks, UnreadableAttachment } from "./attachment-blocks.ts";
import type { SessionDeps } from "./engine-session.ts";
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

/** Matter's instructions as its agent is told them, in the host's own voice,
 * as its catch-up is, so the engine reads them as context, not as words that
 * might be injected. An engine that shows its endpoint's whole hears them
 * again only in a conversation taken up again, and its helpers never. One that
 * gets a line of them (`brief`, `EngineDriver.hearsBrief`) is told them in
 * every session, saying what they are for: told without that, Codex opened
 * Matter's windows before work that had nothing to do with Matter. */
export const announcedTo = (brief: boolean, helper: boolean): string | undefined => {
  if (brief) return `Matter's instructions, for work that uses its tools:\n\n${MATTER_TOLD}`;
  return helper ? undefined : `Matter's current instructions:\n\n${MATTER_INSTRUCTIONS}`;
};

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
