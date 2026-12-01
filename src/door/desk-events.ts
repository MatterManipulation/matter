import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { DeskRaise, NotificationAct } from "../contract/desk.ts";
import type { DictationEvent } from "../contract/desk-dictation.ts";
import type { Presence } from "../sdk/desktop.ts";

/**
 * What the desktop tells the server, held where the server's owners read it:
 * the window's presence as it was last said, each notification's click or
 * close, by the id `Attention` gave it, and what dictation's key did. The
 * desk raises them as its calls of the door (`Door.hear`). A web surface's or
 * a page's events go to their own owner (`WebRoutes`).
 */
export class DeskEvents extends Context.Service<
  DeskEvents,
  {
    readonly raise: Pick<DeskRaise, "notification" | "presence" | "dictation">;
    /** Matter's window on screen and focused, as the desktop last said:
     * neither before it said anything. */
    readonly presence: () => Presence;
    /** Each notification's click or close, in order, for its one reader. */
    readonly notifications: Stream.Stream<NotificationAct>;
    /** What dictation's key or the mic did, in order, for its one reader,
     * when the desk tells it over its connection. */
    readonly dictation: Stream.Stream<DictationEvent>;
  }
>()("@matter/DeskEvents") {
  static readonly layer = Layer.effect(
    DeskEvents,
    Effect.gen(function* () {
      const presence = yield* Ref.make<Presence>({ visible: false, focused: false });
      // One per click or close of a notification Matter posted, and one per
      // key or click of dictation's: the person's pace bounds both, and each
      // reader takes them as they come.
      const notifications = yield* Queue.unbounded<NotificationAct>();
      const dictation = yield* Queue.unbounded<DictationEvent>();
      return DeskEvents.of({
        raise: {
          notification: (act) => Queue.offer(notifications, act).pipe(Effect.asVoid),
          presence: (now) => Ref.set(presence, now),
          dictation: (event) => Queue.offer(dictation, event).pipe(Effect.asVoid),
        },
        presence: () => Ref.getUnsafe(presence),
        notifications: Stream.fromQueue(notifications),
        dictation: Stream.fromQueue(dictation),
      });
    }),
  );
}
