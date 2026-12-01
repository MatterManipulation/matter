import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import type { WebContents } from "electron";
import { matterFailure } from "../sdk/coded-error.ts";
import { WebNotShown, WebStaleRevision } from "./web-commands.ts";
import type { World } from "./web-guard.ts";
import { liveGuest, moveOn, type Surface, tell } from "./web-surface.ts";

/** Opening the inspector is the person's alone. */
class WebPersonOnly extends matterFailure<WebPersonOnly>()("WEB_PERSON_ONLY", {
  message: "Only the person opens a page's inspector, from its own window.",
  agentGuidance: "Ask the person to open it from the page's window: no agent can.",
}) {}

/**
 * Opens or closes a page's inspector, in a window of its own, detached from
 * Matter's. Opening is the person's alone, from a call they made in the
 * quark's window, in the revision they saw; closing takes any revision, so
 * cleanup always works. The inspector is a scope inside its guest's: the
 * guest going, or the page closing, closes it. One per page.
 */
export const devTools = (
  surface: Surface,
  { expectedRevision, open }: { readonly expectedRevision: string; readonly open: boolean },
  person: boolean,
) =>
  Effect.gen(function* () {
    if (open && !person) return yield* new WebPersonOnly();
    const state = yield* Ref.get(surface.state);
    const guest = liveGuest(state);
    if (!guest) return yield* new WebNotShown();
    if (!open) {
      if (state.inspector) yield* Scope.close(state.inspector, Exit.void);
      return undefined;
    }
    if (expectedRevision !== `${state.revision}`)
      return yield* new WebStaleRevision({ revision: `${state.revision}` });
    if (state.inspector) return undefined;
    const inspector = yield* Scope.fork(guest.scope);
    yield* Scope.addFinalizer(
      inspector,
      Ref.update(surface.state, ({ inspector: _, ...now }) => now).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (!guest.contents.isDestroyed()) guest.contents.closeDevTools();
          }),
        ),
      ),
    );
    yield* Ref.update(surface.state, (now) => ({ ...now, inspector }));
    guest.contents.openDevTools({ mode: "detach" });
    return undefined;
  });

/** What its quark hears of the inspector, however it opened or closed: the
 * revision moves on with each, so what an agent prepared before isn't sent. */
export function heardInspector(world: World, surface: Surface, guest: WebContents) {
  guest.on("devtools-opened", () =>
    world.start(
      moveOn(surface).pipe(
        Effect.andThen(tell(surface, { type: "devtools", handle: surface.handle, open: true })),
      ),
    ),
  );
  // The person closed its window, or it was closed: its scope goes with it.
  guest.on("devtools-closed", () =>
    world.start(
      Effect.gen(function* () {
        const { inspector } = yield* Ref.get(surface.state);
        if (inspector) yield* Scope.close(inspector, Exit.void);
        yield* moveOn(surface);
        yield* tell(surface, { type: "devtools", handle: surface.handle, open: false });
      }),
    ),
  );
}
