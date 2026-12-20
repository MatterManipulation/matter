// What a surface says of what an engine needs before its first use, from
// its one state (`EngineView.firstUse`): the conversation, a new box and
// Settings → Providers each say these words and none other.

import type { ConversationHost } from "@matter/ui/host";
import type { EngineId } from "../agent/engines.ts";
import { engineSpec } from "../agent/engines.ts";
import type { FirstUseView } from "../agent/view.ts";
import { problemLine } from "../sdk/errors.ts";

type Readiness = ReturnType<NonNullable<ConversationHost["engineReadiness"]>>;

/** The words for `firstUse` of `engine`, for a stranger: that the
 * person's send readies it, that it is getting ready, or why its download
 * failed, naming the host they can act on. */
export function firstUseWords(engine: EngineId, firstUse: FirstUseView): string {
  const title = engineSpec(engine).title;
  if (firstUse.state === "needed") return `${title} gets ready when you send`;
  if (firstUse.state === "downloading") return `Getting ${title} ready`;
  return problemLine(firstUse.problem);
}

/** What getting it ready is, said once where there is room. */
export const FIRST_USE_DETAIL = "A one-time download";

/** What a message sent meanwhile says, under it, while it waits: as a
 * message waiting for its computer says, "Waits for <name>". */
const firstUseQueued = (engine: EngineId) => `Waits for ${engineSpec(engine).title}`;

/** What the first open's choice says of an engine that isn't ready yet. */
export const FIRST_USE_AHEAD = "Gets ready with a one-time download";

/** A conversation's or a box's readiness on `engine` in `connection`, as
 * Matter's page answers it (`ConversationHost.engineReadiness`): while it
 * gets ready, Send stays open, what is sent waits, and the conversation says
 * so in a line of its own; a setup step the person must take (`setup`) says
 * its own; its failed download is said with `tryAgain` by a conversation at
 * rest, and what waits says why on one whose start failed for it; otherwise,
 * at rest, that the person's send readies it. */
export function firstUseReadiness(
  engine: EngineId,
  firstUse: FirstUseView | undefined,
  connection: string,
  setup: Readiness,
  tryAgain?: () => void,
): Readiness {
  if (firstUse?.state === "downloading")
    return {
      kind: "readying",
      why: firstUseWords(engine, firstUse),
      detail: FIRST_USE_DETAIL,
      queued: firstUseQueued(engine),
    };
  if (setup || !firstUse) return setup;
  if (firstUse.state === "failed" && (connection === "stopped" || connection === "failed"))
    return {
      kind: "failed",
      problem: firstUse.problem,
      queued: firstUseQueued(engine),
      ...(tryAgain ? { tryAgain } : {}),
    };
  if (connection !== "stopped") return setup;
  return { kind: "note", placeholder: firstUseWords(engine, firstUse) };
}
