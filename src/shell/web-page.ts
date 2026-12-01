import { randomBytes } from "node:crypto";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { WebContents } from "electron";
import { matterFailure } from "../sdk/coded-error.ts";
import { keyEventsOf } from "./web-rules.ts";

/** What Electron's debugger says by itself, when a command never reached
 * DevTools or its target went while it ran (`electron_api_debugger.cc`):
 * none of it is the page refusing a command. */
const DEBUGGER_OWN = new Set([
  "No target available",
  "target closed while handling command",
  "Invalid method",
  "Invalid sessionId",
]);

/** Whether a rejected `sendCommand` is DevTools' answer to the command: an
 * error with DevTools' words, which Electron passes on as they are. */
const refusedByDevTools = (error: unknown) =>
  error instanceof Error && !DEBUGGER_OWN.has(error.message);

/** DevTools' own refusal (a node that is gone, a context a navigation
 * destroyed) is the page's doing, which the quark handles: its words are
 * DevTools' and kept here. */
class WebCommandFailed extends matterFailure<WebCommandFailed>()("WEB_COMMAND_FAILED", {
  message: "The page couldn't carry out that command.",
  agentGuidance: `The page's DevTools refused the command.`,
}) {}
/** Its guest can't be reached: Matter can't check what it does, so it doesn't stay. */
class WebPageUnreachable extends Data.TaggedError("WebPageUnreachable")<{
  readonly cause: unknown;
}> {}

/** What `sendCommand` rejected with, for `command` to sort. */
class Rejected extends Data.TaggedError("Rejected")<{ readonly error: unknown }> {}

/** An input event Electron reported, as much of it as says whose it is. */
type HeardInput = { type: string; _modifiers?: number };

/** Chromium's mark on the input events DevTools sends (`kFromDebugger`),
 * which Electron reports in `_modifiers` on every kind but the mouse's. */
const FROM_DEBUGGER = 1 << 23;

/** A press Matter's command makes, as Electron reports it. */
type Press = { readonly button: unknown; readonly clickCount: unknown };

/** What a surface hears of its page, run by the surface's own runner. */
export interface PageHeard {
  /** A new document committed in the main frame. */
  readonly document: Effect.Effect<void>;
  /** A DevTools event of the page's. */
  readonly event: (method: string, params: unknown) => Effect.Effect<void>;
  /** A command is about to press in the page, in whichever frame. */
  readonly pressed: Effect.Effect<void>;
}

/** One surface's page as main alone reaches it: the DevTools session of its
 * guest. Commands come only through `send`, which the surface admits; events
 * go to its quark. It tells Matter's input events from the person's. */
export interface WebPage {
  readonly guest: WebContents;
  /** The document the page shows, opaquely: another for each document it
   * commits (a reload too) and for each guest, the same through a fragment
   * or history change within it. */
  readonly document: Effect.Effect<string>;
  /** Sends a command the surface admitted. A press it makes is told before it
   * goes, and a mouse press is expected until the command answers. Keys and
   * text go to the page's own widget, its focused element: DevTools would
   * send them where Matter's window has its focus, Matter's own page
   * included, and the page needs no focus of the window for them. */
  readonly send: (
    method: string,
    params: Record<string, unknown>,
  ) => Effect.Effect<unknown, WebCommandFailed>;
  /** Whether an input event the page heard is Matter's own: a key it types,
   * or one DevTools marked. If not, it is the person's. A mouse press is
   * `claimsPress`'s. */
  readonly sends: (input: HeardInput) => Effect.Effect<boolean>;
  /** Whether a mouse press, in any frame of the page, is one a command in
   * flight makes, its button and clicks matched once; if not, the person's. */
  readonly claimsPress: (mouse: { button?: string; clickCount?: number }) => Effect.Effect<boolean>;
  /** Whether its quark enabled the Page domain, so it hears the page's dialogs. */
  readonly hearsDialogs: Effect.Effect<boolean>;
  /** True while a command's keys go to the page: Electron reports each as it is sent. */
  readonly typing: Effect.Effect<boolean>;
}

/** What a page is told, in its own words. */
interface Told {
  readonly loads: number;
  /** The presses Matter's commands in flight make and Electron hasn't reported yet. */
  readonly pressing: readonly Press[];
  readonly hearsDialogs: boolean;
  readonly typing: boolean;
}

/** `guest`'s DevTools session, attached for the scope it is asked in and
 * detached as that ends. A guest whose debugger refuses to attach is
 * unreachable. */
export const attachPage = Effect.fn("attachPage")(function* (
  guest: WebContents,
  heard: PageHeard,
  start: <A, E>(effect: Effect.Effect<A, E>) => void,
) {
  const cdp = guest.debugger;
  yield* Effect.acquireRelease(
    Effect.try({
      try: () => cdp.attach("1.3"),
      catch: (cause) => new WebPageUnreachable({ cause }),
    }),
    () =>
      Effect.sync(() => {
        // A guest gone has nothing attached.
        if (!guest.isDestroyed() && cdp.isAttached()) cdp.detach();
      }),
  );
  /** This page's life, which with its documents counted names `document`. */
  const life = randomBytes(6).toString("hex");
  const told = yield* Ref.make<Told>({
    loads: 0,
    pressing: [],
    hearsDialogs: false,
    typing: false,
  });
  cdp.on("message", (_event, method, params) => start(heard.event(method, params)));
  guest.on("did-navigate", () =>
    start(
      Ref.update(told, (now) => ({ ...now, loads: now.loads + 1 })).pipe(
        Effect.andThen(heard.document),
      ),
    ),
  );

  const send = sending(guest, told, heard.pressed);
  return {
    guest,
    document: Effect.map(Ref.get(told), ({ loads }) => `${life}.${loads.toString(36)}`),
    send,
    sends: (input: HeardInput) =>
      Effect.map(
        Ref.get(told),
        ({ typing }) =>
          typing ||
          (typeof input._modifiers === "number" && (input._modifiers & FROM_DEBUGGER) !== 0),
      ),
    claimsPress: (mouse: { button?: string; clickCount?: number }) =>
      Ref.modify(told, (now): [boolean, Told] => {
        const at = now.pressing.findIndex(
          (press) => press.button === mouse.button && press.clickCount === mouse.clickCount,
        );
        if (at < 0) return [false, now];
        return [true, { ...now, pressing: now.pressing.filter((_, index) => index !== at) }];
      }),
    hearsDialogs: Effect.map(Ref.get(told), ({ hearsDialogs }) => hearsDialogs),
    typing: Effect.map(Ref.get(told), ({ typing }) => typing),
  } satisfies WebPage;
});

/** How a page sends a command main admitted (`WebPage.send`). */
const sending = (guest: WebContents, told: Ref.Ref<Told>, pressed: Effect.Effect<void>) => {
  const cdp = guest.debugger;
  const type = (params: Record<string, unknown>) =>
    Effect.acquireUseRelease(
      Ref.update(told, (now) => ({ ...now, typing: true })),
      () =>
        Effect.sync(() => {
          for (const event of keyEventsOf(params)) guest.sendInputEvent(event);
        }),
      () => Ref.update(told, (now) => ({ ...now, typing: false })),
    );

  const command = (method: string, params: Record<string, unknown>) =>
    Effect.tryPromise({
      try: () => cdp.sendCommand(method, params),
      catch: (error) => new Rejected({ error }),
    }).pipe(
      // Anything but DevTools' refusal stays what it is: a defect.
      Effect.catchTag("Rejected", ({ error }) =>
        refusedByDevTools(error) ? Effect.fail(new WebCommandFailed()) : Effect.die(error),
      ),
    );

  const send = Effect.fn("WebPage.send")(function* (
    method: string,
    params: Record<string, unknown>,
  ) {
    if (method === "Input.insertText") {
      yield* Effect.promise(() =>
        guest.insertText(typeof params.text === "string" ? params.text : ""),
      );
      return {};
    }
    if (method === "Input.dispatchKeyEvent") {
      yield* type(params);
      return {};
    }
    const press: Press | undefined =
      method === "Input.dispatchMouseEvent" && params.type === "mousePressed"
        ? { button: params.button, clickCount: params.clickCount ?? 0 }
        : undefined;
    if (press || (method === "Input.dispatchTouchEvent" && params.type === "touchStart"))
      yield* pressed;
    if (!press) return yield* sent(method, yield* command(method, params));
    return yield* Effect.acquireUseRelease(
      Ref.update(told, (now) => ({ ...now, pressing: [...now.pressing, press] })),
      () => command(method, params),
      () =>
        Ref.update(told, (now) => ({
          ...now,
          pressing: now.pressing.filter((each) => each !== press),
        })),
    );
  });
  /** What a command answered, the Page domain's switch kept. */
  const sent = (method: string, answer: unknown) =>
    method === "Page.enable" || method === "Page.disable"
      ? Effect.as(
          Ref.update(told, (now) => ({ ...now, hearsDialogs: method === "Page.enable" })),
          answer,
        )
      : Effect.succeed(answer);

  return send;
};
