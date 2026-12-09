import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { catchUp, catchUpCharLimit, toldBefore } from "../catch-up.ts";
import { EngineRefused } from "../drivers/engine.ts";
import { loggedAccount } from "../engine-failures.ts";
import { allowsNoMore } from "../engines.ts";
import type { PromptSend, TurnPort } from "../turns.ts";
import type { Live } from "./connection.ts";
import type { SessionError } from "./failures.ts";
import { toolsNews } from "./matter-tools.ts";
import type { SessionState } from "./state.ts";

interface Port
  extends Pick<
    SessionState,
    | "deps"
    | "scope"
    | "view"
    | "unread"
    | "told"
    | "heardAnnounced"
    | "heardTools"
    | "toolsLost"
    | "cutOffNote"
    | "lane"
    | "set"
    | "updateSession"
  > {
  resumable(live: Live): Effect.Effect<void>;
  restart(reason: string): Effect.Effect<void, SessionError>;
}
export function turnPort(port: Port, live: Live): TurnPort {
  const { link, session } = live;
  /** Between turns, an engine that keeps the tools it listed lists Matter's
   * again once they moved; one that couldn't yet tries before the next prompt,
   * and its agent meanwhile reaches a new quark through matter_quark_call. */
  const relisted = Effect.gen(function* () {
    const moves = port.deps.toolsMoved;
    if (!moves || !session.relist) return;
    const now = yield* moves;
    if (now === live.toolsListed) return;
    const done = yield* link.scoped(session.relist).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          port.deps.log(`Matter's tools weren't listed again: ${loggedAccount(error)}`);
          return false;
        }),
      ),
    );
    if (done) live.toolsListed = now;
  });
  const stoppedFirst = new EngineRefused({ message: "It was stopped before it was sent." });
  /** A helper's prompt never goes past its bound, nor a send's that ended
   * (stopped, or its session closed) while it was made ready: both read last,
   * with nothing awaited after them but the prompt. A parent that narrowed
   * while its turn was taken refuses it, and its next turn starts within the bound. */
  const mayGo = Effect.fn("TurnPort.mayGo")(function* (send: PromptSend) {
    if (port.deps.bound) {
      const bound = yield* port.deps.bound();
      if (!allowsNoMore(port.deps.engine, yield* Ref.get(live.mode), bound))
        return yield* new EngineRefused({
          message: "This helper's access narrowed as its work started. Give it the work again.",
        });
    }
    if (!(yield* send.live)) return yield* stoppedFirst;
  });
  /** The copy it works in, made ready for the message about to go, and what
   * it is told of it: Stop ends the ask, as the session's end does. */
  const prepared = Effect.fn("TurnPort.prepared")(function* (send: PromptSend) {
    const ready = port.deps.copy;
    if (!ready) return undefined;
    yield* port.set({ preparing: true });
    return yield* ready.pipe(
      Effect.mapError(
        ({ message, guidance, cause }) =>
          new EngineRefused({ message: [message, guidance].filter(Boolean).join(" "), cause }),
      ),
      Effect.raceFirst(Effect.andThen(send.stopped, stoppedFirst)),
      Effect.ensuring(port.set({ preparing: undefined })),
    );
  });
  return {
    prompt: Effect.fn("TurnPort.prompt")(function* (input, turn, command, speaker, send) {
      // Saved in the session file's order, not waited for: a slow disk holds no prompt.
      yield* port.lane(port.resumable(live)).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Saving the engine session failed", cause)),
        Effect.forkIn(link.scope),
      );
      yield* relisted;
      const copy = yield* prepared(send);
      // Changed instructions and what the session missed go before its first prompt,
      // set apart from it (`toldBefore`), but a command's: an engine runs one
      // only from its prompt's first part.
      if (command) {
        yield* mayGo(send);
        return yield* link.scoped(session.prompt({ input, turn, speaker }));
      }
      const profile = port.deps.instructions?.();
      const clearedNotice =
        session.carriesInstructions !== undefined && !profile
          ? "Your earlier conversation instructions were cleared and no longer apply."
          : undefined;
      const instructions =
        [profile ?? clearedNotice, copy].filter(Boolean).join("\n\n") || undefined;
      const known = [port.deps.announced, instructions].filter(Boolean).join("\n\n");
      const digest = known ? createHash("sha256").update(known).digest("hex") : undefined;
      const changed = digest !== undefined && digest !== (yield* Ref.get(port.told));
      // If this connection's native system prompt still holds `profile` unchanged,
      // don't repeat it in the prompt; once any later prompt overrides or clears
      // it, `live.nativeInstructions` is cleared so restoring `profile` sends it.
      const nativeMatches =
        profile !== undefined &&
        live.nativeInstructions !== undefined &&
        live.nativeInstructions === profile;
      const profileToTell = nativeMatches ? undefined : (profile ?? clearedNotice);
      const unheardInstructions = [profileToTell, copy].filter(Boolean).join("\n\n") || undefined;
      const unheardKnown =
        [port.deps.announced, unheardInstructions].filter(Boolean).join("\n\n") || undefined;
      const telling = changed
        ? (yield* Ref.get(port.heardAnnounced))
          ? unheardInstructions
          : unheardKnown
        : undefined;
      const heard = yield* Ref.get(port.heardTools);
      const tools = yield* toolsNews(port.heardTools, live.id, yield* Ref.get(port.toolsLost));
      const usage = (yield* port.view).usage;
      const promptChars =
        (telling?.length ?? 0) +
        (tools?.length ?? 0) +
        input.reduce((sum, part) => sum + (part.kind === "text" ? part.text.length : 1_000), 0);
      const peekedUnread = yield* Ref.get(port.unread);
      const catchUpBudget = peekedUnread
        ? {
            ...(usage
              ? { contextSize: usage.size, contextUsed: peekedUnread.joining ? 0 : usage.used }
              : {}),
            promptChars,
          }
        : undefined;
      const missedRef =
        peekedUnread && catchUpCharLimit(catchUpBudget) > 0
          ? yield* Ref.getAndSet(port.unread, undefined)
          : undefined;
      const missed = missedRef
        ? catchUp(missedRef.entries, missedRef.joining, catchUpBudget)
        : undefined;
      const noteRef = yield* Ref.getAndSet(port.cutOffNote, undefined);
      const before = [telling, missed, tools, noteRef].filter(Boolean).join("\n\n");
      yield* mayGo(send).pipe(
        Effect.tapError(() =>
          Ref.update(port.unread, (unread) => unread ?? missedRef).pipe(
            Effect.andThen(Ref.set(port.heardTools, heard)),
            Effect.andThen(Ref.update(port.cutOffNote, (note) => note ?? noteRef)),
          ),
        ),
      );
      yield* link
        .scoped(
          session.prompt({
            input: toldBefore(before, input),
            turn,
            speaker,
          }),
        )
        .pipe(
          Effect.tapError(() =>
            // Only a turn that never started is told it again.
            Ref.update(port.unread, (unread) => unread ?? missedRef).pipe(
              Effect.andThen(Ref.set(port.heardTools, heard)),
              Effect.andThen(Ref.update(port.cutOffNote, (note) => note ?? noteRef)),
            ),
          ),
        );
      // A turn that started has what went before it, however it ends
      // (a quark that stops cuts its agents' turns short).
      if (changed) {
        if (!nativeMatches) live.nativeInstructions = undefined;
        yield* Ref.set(port.told, digest);
        yield* port.lane(port.updateSession((file) => ({ ...file, told: digest }))).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Saving which instructions the engine heard failed", cause),
          ),
          Effect.forkIn(link.scope),
        );
      }
    }),
    scope: link.scope,
    cancel: link.scoped(session.interrupt),
    // Read last, as the prompt's is: a helper's steer into a turn wider
    // than its bound now isn't taken, and waits for its next turn.
    steer: (input, message, speaker, held) =>
      Effect.gen(function* () {
        if (
          port.deps.bound &&
          !allowsNoMore(port.deps.engine, yield* Ref.get(live.mode), yield* port.deps.bound())
        )
          return { kind: "not-taken" as const };
        return yield* link.scoped(session.steer({ input, message, speaker, held }));
      }),
    attach: (attachments) =>
      port.deps.attach(attachments, live.catalogue.images, live.catalogue.files === true),
    kill: (reason) =>
      port.restart(reason).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Restarting the engine failed", cause)),
        Effect.forkIn(port.scope),
        Effect.asVoid,
      ),
    get ended() {
      return link.ended;
    },
  };
}
