import * as Effect from "effect/Effect";
import { makeConversationFeed } from "../src/agent/conversation-feed.ts";
import type { EngineSession } from "../src/agent/engine-session.ts";
import type { Entry } from "../src/home/transcript.ts";
import { sessionHarness } from "./session-harness.ts";

/** A conversation's feed over a session the harness makes, as its holder's is. */
export const fed = Effect.fn("SameId.fed")(function* (
  script: Parameters<typeof sessionHarness>[0] = {},
  options: Parameters<typeof sessionHarness>[1] = {},
) {
  let session: EngineSession | undefined;
  const feed = yield* makeConversationFeed({
    emitMs: 10,
    session: () => session,
    emit: () => Effect.void,
  });
  const harness = yield* sessionHarness(script, {
    ...options,
    feed: { entries: feed.entries, settle: feed.settle },
  });
  session = harness.session;
  /** The person's message, as their box sends it. */
  const send = (id: string, text: string) => feed.person({ id, text });
  /** Each of the journal's records of the person's message `id`. */
  const recordsOf = (id: string) =>
    harness.session
      .transcript()
      .pipe(
        Effect.map((all: readonly Entry[]) =>
          all.filter((entry) => entry.kind === "user" && entry.id === id),
        ),
      );
  return { ...harness, feed, send, recordsOf };
});
