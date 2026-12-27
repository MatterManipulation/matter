import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import type { Input, WebContents } from "electron";
import { commandKey } from "../renderer/command-key.ts";
import { doubleTap } from "../renderer/double-tap.ts";
import { WEB_INPUT_KINDS, WEB_LIMITS, type WebInputKind } from "../sdk/web.ts";
import { heardInspector } from "./web-devtools.ts";
import { guard, type World, withoutBoxes } from "./web-guard.ts";
import { attachPage, type WebPage } from "./web-page.ts";
import { contextMenuOf, matterPress, shortcutOf } from "./web-rules.ts";
import { changed, liveGuest, moveOn, personal, type Surface, tell, update } from "./web-surface.ts";

/** Input of the person's own, as a page hears it (`WEB_INPUT_KINDS`): a
 * press, not a move. A touch of theirs begins with `touchStart`; the taps
 * Chromium makes of Matter's touches carry no DevTools mark, so taps aren't
 * counted. */
const PERSON_INPUT: ReadonlySet<string> = new Set(WEB_INPUT_KINDS);
const isPersonInput = (type: string): type is WebInputKind => PERSON_INPUT.has(type);

/** A page's DevTools event, for its quark, bounded. */
const forward = (surface: Surface, method: string, params: unknown) =>
  tell(surface, {
    type: "cdp",
    handle: surface.handle,
    method,
    ...(JSON.stringify(params ?? null).length > WEB_LIMITS.eventBytes
      ? { dropped: true as const }
      : { params }),
  });

/** The surface's guest went: it can be drawn again, as another guest. */
const guestGone = (world: World, surface: Surface, guest: WebContents) =>
  Effect.gen(function* () {
    const state = yield* Ref.get(surface.state);
    if (state.guest?.contents !== guest) return;
    yield* Ref.set(surface.state, { ...state, guest: undefined, shown: false });
    yield* Scope.close(state.guest.scope, Exit.void);
    if (!(yield* Ref.get(world.surfaces)).has(surface.handle)) return;
    yield* world.asks.endOf(surface);
    yield* moveOn(surface);
  });

/** Its page's own life: the navigations its quark hears, a crash, find,
 * sound and zoom. */
function heardLife(world: World, surface: Surface, guest: WebContents) {
  const navigation = (phase: "start" | "redirect", url: string) =>
    world.start(tell(surface, { type: "navigation", handle: surface.handle, phase, url }));
  guest.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) navigation("start", details.url);
  });
  guest.on("did-redirect-navigation", (details) => {
    if (details.isMainFrame) navigation("redirect", details.url);
  });
  guest.on("did-navigate", () => world.start(update(surface, ({ crashed: _, ...now }) => now)));
  guest.on("render-process-gone", (_event, { reason }) =>
    world.start(
      Ref.update(surface.state, (now) => ({ ...now, crashed: reason })).pipe(
        Effect.andThen(moveOn(surface)),
        Effect.andThen(world.asks.endOf(surface)),
      ),
    ),
  );
  guest.on("found-in-page", (_event, result) =>
    world.start(
      update(surface, (now) =>
        now.find
          ? {
              ...now,
              find: { ...now.find, active: result.activeMatchOrdinal, matches: result.matches },
            }
          : now,
      ),
    ),
  );
  guest.on("audio-state-changed", ({ audible }) =>
    world.start(update(surface, (now) => ({ ...now, audible }))),
  );
  guest.on("zoom-changed", () => world.start(changed(surface)));
}

/** The person's own input in the page (`WebPage.sends`): a press counted
 * where it lands, in whichever frame. */
function heardInput(world: World, surface: Surface, guest: WebContents, page: WebPage) {
  guest.on("input-event", (_event, input) => {
    const kind = input.type;
    if (!isPersonInput(kind)) return;
    world.start(
      Effect.gen(function* () {
        // A press is counted as it comes (`before-mouse-event`); in the page's
        // own frame, here is where it landed in the surface's box.
        if (kind === "mouseDown") {
          const { x, y } = input as { x?: number; y?: number };
          if (x !== undefined && y !== undefined)
            yield* Ref.update(surface.state, (now) => ({
              ...now,
              press: { ...now.press, at: { x, y } },
            }));
          return;
        }
        const byCommand = yield* page.sends(input);
        yield* Ref.update(surface.state, (now) => ({
          ...now,
          press: { byCommand },
          keysClosed: !byCommand && kind === "touchStart" ? false : now.keysClosed,
        }));
        if (!byCommand) yield* personal(surface, { kind, from: "page" });
      }),
    );
  });
  // A press, in any frame of the page: one into another site's frame goes
  // to that frame's own widget, which input-event doesn't hear.
  guest.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type !== "mouseDown") return;
    world.start(
      Effect.gen(function* () {
        const byCommand = yield* page.claimsPress(mouse);
        yield* Ref.update(surface.state, (now) => ({
          ...now,
          press: { byCommand },
          keysClosed: byCommand,
        }));
        if (!byCommand)
          yield* personal(surface, {
            kind: "mouseDown",
            from: "page",
            at: { x: mouse.x, y: mouse.y },
          });
      }),
    );
  });
  // The person's right-click, for the quark's own menu; Matter shows none.
  // Electron places it in Matter's page, so where is the press's own.
  guest.on("context-menu", (_event, params) =>
    world.start(
      Effect.gen(function* () {
        const { press } = yield* Ref.get(surface.state);
        if (press.byCommand) return;
        const at = params.menuSourceType === "mouse" ? press.at : undefined;
        yield* tell(surface, {
          type: "context-menu",
          handle: surface.handle,
          ...(at ? { at } : {}),
          ...contextMenuOf(params),
        });
      }),
    ),
  );
}

/** What a key in the page does, decided in its turn. */
type KeyVerdict =
  | { kind: "page" }
  | { kind: "matter"; repeat: boolean; press: NonNullable<ReturnType<typeof matterPress>> }
  | { kind: "closed"; keyDown: boolean }
  | { kind: "quark"; repeat: boolean; shortcut: NonNullable<ReturnType<typeof shortcutOf>> };

const keyVerdict = (
  world: World,
  surface: Surface,
  page: WebPage,
  input: Input,
): Effect.Effect<KeyVerdict> =>
  Effect.gen(function* () {
    if (yield* page.typing) return { kind: "page" };
    const state = yield* Ref.get(surface.state);
    const shortcut = input.type === "keyDown" && shortcutOf(state.shortcuts, input);
    if (shortcut) return { kind: "quark", repeat: input.isAutoRepeat, shortcut };
    // One of Matter's own shortcuts, after its quark's: the page never has
    // the key, and Matter's page runs it where the page shows.
    const press =
      input.type === "keyDown"
        ? matterPress(yield* Ref.get(world.chords), input, process.platform === "darwin")
        : undefined;
    if (press) return { kind: "matter", repeat: input.isAutoRepeat, press };
    return state.keysClosed
      ? { kind: "closed", keyDown: input.type === "keyDown" }
      : { kind: "page" };
  });

/** A shortcut its quark takes is the person's, before the page has it:
 * Electron reports no key a command sends here. */
function heardKeys(world: World, surface: Surface, guest: WebContents, page: WebPage) {
  // The command key tapped twice in the page, which Matter's page never hears
  // there: told to it as that key alone, its own double tap (`Nucleus`). The
  // page keeps the taps.
  const command = commandKey(process.platform).key;
  const tapped = doubleTap(command, () =>
    world.said({
      type: "window",
      push: "matter.web.onShortcut",
      args: [
        surface.handle,
        {
          key: command,
          code: `${command}Left`,
          metaKey: command === "Meta",
          ctrlKey: command === "Control",
          altKey: false,
          shiftKey: false,
        },
      ],
    }),
  );
  // As Matter's own window has it: a press, the wheel or the page losing the
  // keyboard between the taps (a Ctrl-click) make them none; so do the keys a
  // command sends, never the person's.
  guest.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown" || mouse.type === "mouseWheel") tapped.reset();
  });
  guest.on("blur", tapped.reset);
  guest.on("before-input-event", (event, input) => {
    const key = { key: input.key, repeat: input.isAutoRepeat, timeStamp: performance.now() };
    if (world.now(page.typing)) tapped.reset();
    else if (input.type === "keyDown") tapped.keydown(key);
    else if (input.type === "keyUp") tapped.keyup(key);
    const verdict = world.now(keyVerdict(world, surface, page, input));
    if (verdict.kind === "page") return;
    event.preventDefault();
    if (verdict.kind === "matter") {
      if (!verdict.repeat)
        world.said({
          type: "window",
          push: "matter.web.onShortcut",
          args: [surface.handle, verdict.press],
        });
      return;
    }
    // A command's press gives the page the window's focus, which Matter's page
    // hands straight back (`WebSurface`): until the person presses or taps in
    // it themselves, the person's keys that reach it in between aren't the
    // page's, and go nowhere. Matter's page may not have heard the page take
    // its focus (none does in a window that wasn't the active app's): it
    // takes it back now.
    if (verdict.kind === "closed") {
      if (verdict.keyDown)
        world.said({ type: "window", push: "matter.web.onFocusBack", args: [surface.handle] });
      return;
    }
    if (verdict.repeat) return;
    const { shortcut } = verdict;
    world.start(
      personal(surface, { kind: "keyDown", from: "page" }).pipe(
        Effect.andThen(
          tell(surface, {
            type: "shortcut",
            handle: surface.handle,
            key: shortcut.key,
            meta: !!shortcut.meta,
            ctrl: !!shortcut.ctrl,
            alt: !!shortcut.alt,
            shift: !!shortcut.shift,
          }),
        ),
      ),
    );
  });
}

/** The page's DevTools session, attached in the guest's own scope: what it
 * hears goes to the surface through the layer's runner. */
const pageOf = (world: World, surface: Surface, guest: WebContents, scope: Scope.Scope) =>
  attachPage(
    guest,
    {
      document: Effect.gen(function* () {
        yield* Ref.update(surface.state, ({ find: _, ...now }) => now);
        yield* moveOn(surface);
        yield* world.asks.endOf(surface);
        const state = yield* Ref.get(surface.state);
        yield* tell(surface, {
          type: "navigation",
          handle: surface.handle,
          phase: "commit",
          url: guest.getURL(),
          ...(state.guest ? { document: yield* state.guest.page.document } : {}),
        });
      }),
      event: (method, params) => forward(surface, method, params),
      // Armed before its echo, which a frame of another site never sends here.
      pressed: Ref.update(surface.state, (now) => ({
        ...now,
        press: { byCommand: true },
        keysClosed: true,
      })),
    },
    world.start,
  ).pipe(Scope.provide(scope));

/** A surface's guest, as its `<webview>` attached: guarded before it loads
 * anything, its DevTools session attached for as long as it lives. A guest
 * Matter can't reach can't be checked: it doesn't stay, and says why. */
export const bindGuest = (world: World, surface: Surface, guest: WebContents) =>
  Effect.gen(function* () {
    if (liveGuest(yield* Ref.get(surface.state))) return guest.close();
    const scope = yield* Scope.fork(surface.scope);
    yield* Ref.update(world.contents, (all) => new Map(all).set(guest.id, surface));
    yield* Scope.addFinalizer(
      scope,
      Ref.update(world.contents, (all) => {
        const rest = new Map(all);
        rest.delete(guest.id);
        return rest;
      }),
    );
    guard(world, surface, guest, "guest");
    // Registered first: a guest that goes, however early, lets the surface be drawn again.
    guest.once("destroyed", () => world.start(guestGone(world, surface, guest)));
    const page = yield* Effect.exit(pageOf(world, surface, guest, scope));
    if (Exit.isFailure(page)) {
      yield* Scope.close(scope, Exit.void);
      guest.close();
      // It went: the surface can be drawn again, and says why it isn't.
      yield* Ref.update(surface.state, (now) => ({ ...now, crashed: "unreachable", shown: false }));
      return yield* moveOn(surface);
    }
    yield* Ref.update(surface.state, ({ crashed: _, ...now }) => ({
      ...now,
      guest: { contents: guest, page: page.value, scope },
    }));
    yield* moveOn(surface);
    guest.setWebRTCIPHandlingPolicy("default_public_interface_only");
    heardLife(world, surface, guest);
    // Its dialogs are its quark's to answer (`Page.javascriptDialogOpening`):
    // one the quark doesn't hear yet is dismissed.
    withoutBoxes(guest, () => world.now(page.value.hearsDialogs));
    heardInput(world, surface, guest, page.value);
    heardInspector(world, surface, guest);
    heardKeys(world, surface, guest, page.value);
    yield* changed(surface);
  });
