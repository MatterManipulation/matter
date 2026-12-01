import { stat } from "node:fs/promises";
import * as Effect from "effect/Effect";
import type { MessageDraft } from "../home/transcript.ts";
import type { AgentDescriptor } from "../sdk/agents.ts";
import { AgentDescriptorChanged, AgentFolderMissing } from "./conversation-failures.ts";
import type { QuarkAgentOwner, QuarkOrigin } from "./quark-sessions.ts";
/** Its folder names what an agent is: it never changes under it. */
export function fixed(recorded: AgentDescriptor, asked: AgentDescriptor) {
  if (recorded.folder !== asked.folder)
    throw new AgentDescriptorChanged({ folder: recorded.folder });
}

/** What an agent asked for again keeps what it started with: its engine,
 * starting choices and access are saved on creation only, and its engine
 * moves by `switchEngine`, the rest by the person. */
export function startedAs(asked: AgentDescriptor, recorded: AgentDescriptor): AgentDescriptor {
  const { engine: _engine, choices: _choices, access: _access, ...rest } = asked;
  return {
    ...rest,
    engine: recorded.engine,
    ...(recorded.choices ? { choices: recorded.choices } : {}),
    ...(recorded.access ? { access: recorded.access } : {}),
  };
}

/** The folder must be one now: an agent never works somewhere else instead. */
export const folderOf = (path: string) =>
  Effect.tryPromise({
    try: () => stat(path),
    catch: () => new AgentFolderMissing({ folder: path }),
  }).pipe(
    Effect.filterOrFail(
      (found) => found.isDirectory(),
      () => new AgentFolderMissing({ folder: path }),
    ),
    Effect.asVoid,
  );

/** A quark's or another agent's message as Matter journals it: the
 * sender's words, and what it carries kept apart from them, as a person's
 * message keeps it (`prompt` frames it for the engine). */
export function draftOf(
  owner: QuarkAgentOwner,
  message: {
    id: string;
    text: string;
    from: Exclude<QuarkOrigin, { kind: "person" }>;
    context?: Extract<MessageDraft, { kind: "matter" }>["context"];
    gluons?: Extract<MessageDraft, { kind: "matter" }>["gluons"];
  },
): Extract<MessageDraft, { kind: "matter" }> {
  const { id, text, from, context, gluons } = message;
  return {
    kind: "matter",
    id,
    text,
    quark: owner.quark,
    ...(from.writer ? { writer: from.writer } : {}),
    ...(context?.length ? { context } : {}),
    ...(gluons?.length ? { gluons } : {}),
  };
}
