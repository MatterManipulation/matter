import { realpath } from "node:fs/promises";
import * as Effect from "effect/Effect";
import type { AgentEngine } from "../sdk/agents.ts";
import { AgentForkRefused } from "../sdk/failures.ts";
import { engineSpec } from "./engines.ts";
import type { Parent } from "./own-conversations.ts";

/** Whether two spellings name one folder, through `..`, a trailing separator
 * or a link. One that doesn't resolve is no folder's same. */
const samePlace = (one: string, other: string) =>
  one === other
    ? Effect.succeed(true)
    : Effect.all(
        [Effect.tryPromise(() => realpath(one)), Effect.tryPromise(() => realpath(other))],
        { concurrency: 2 },
      ).pipe(
        Effect.map(([first, second]) => first === second),
        Effect.orElseSucceed(() => false),
      );

/** Whether `parent` can fork at `turn` into `folder`, by the limit of the
 * checkpoint's engine (the origin may since have changed engines; one that
 * forks nowhere made no checkpoint, so its own limit is the current engine's), and the
 * folder the fork then works in: none given is the parent's, and one that
 * names the parent's own place is the parent's as recorded, so everything
 * after compares one spelling. */
export const checkFork = Effect.fn("QuarkFork.check")(function* (
  parent: Parent,
  turn: string,
  currentEngine: AgentEngine,
  folder?: string,
) {
  const ended = parent.entries.find((entry) => entry.kind === "turn" && entry.id === turn);
  const checkpoint =
    ended?.kind === "turn" && ended.outcome === "completed" ? ended.checkpoint : undefined;
  const fork = engineSpec(checkpoint?.engine ?? currentEngine).limits.fork;
  if (fork === "none") return yield* new AgentForkRefused({ reason: "unsupported", fork });
  if (!checkpoint) return yield* new AgentForkRefused({ reason: "turn", fork });
  if (folder === undefined || (yield* samePlace(folder, parent.folder))) return parent.folder;
  if (fork === "same-folder") return yield* new AgentForkRefused({ reason: "folder", fork });
  return folder;
});
