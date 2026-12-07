import { EventEmitter } from "node:events";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import type { WebContents } from "electron";
import { expect, test } from "vitest";
import { capture } from "../src/shell/web-capture.ts";
import { attachPage, type WebPage } from "../src/shell/web-page.ts";

/** A command sent as main sends it, its outcome as a promise. */
const send = (page: WebPage, method: string, params: Record<string, unknown>) =>
  Effect.runPromise(page.send(method, params));

/** Chromium's mark on the input DevTools sends, as Electron reports it. */
const FROM_DEBUGGER = 1 << 23;

/** A guest whose DevTools commands answer only when the test says, or are
 * refused by DevTools with `refusal`. */
function guest(refusal?: Error) {
  const answers: (() => void)[] = [];
  const cdp = Object.assign(new EventEmitter(), {
    attach() {},
    isAttached: () => true,
    isDestroyed: () => false,
    detach() {},
    sendCommand: () =>
      refusal ? Promise.reject(refusal) : new Promise<void>((resolve) => answers.push(resolve)),
  });
  /** Whose each key Electron reported was, as it reports them: while it sends them. */
  const keys: { type: string; matter: boolean }[] = [];
  const contents = Object.assign(new EventEmitter(), {
    debugger: cdp,
    sendInputEvent: (event: { type: string }) => {
      keys.push({ type: event.type, matter: Effect.runSync(page.sends({ type: event.type })) });
    },
  });
  /** How many presses Matter told of before they went. */
  let pressed = 0;
  const page: WebPage = Effect.runSync(
    Scope.provide(Scope.makeUnsafe())(
      attachPage(
        contents as unknown as WebContents,
        {
          document: Effect.void,
          event: () => Effect.void,
          pressed: Effect.sync(() => {
            pressed += 1;
          }),
        },
        Effect.runFork,
      ),
    ),
  );
  const answerAll = () => {
    for (const answer of answers.splice(0)) answer();
  };
  return { page, answerAll, keys, pressed: () => pressed };
}

test("while Matter's wheel goes, a wheel DevTools didn't send is the person's", async () => {
  const { page, answerAll } = guest();
  const wheel = send(page, "Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: 5,
    y: 5,
    deltaY: 120,
  });
  // As Electron reported a person's wheel, and then Matter's own.
  expect(Effect.runSync(page.sends({ type: "mouseWheel", _modifiers: 0 }))).toBe(false);
  expect(Effect.runSync(page.sends({ type: "mouseWheel", _modifiers: FROM_DEBUGGER }))).toBe(true);
  answerAll();
  await wheel;
  // An event Electron reports without the mark is the person's.
  expect(Effect.runSync(page.sends({ type: "keyDown" }))).toBe(false);
});

test("a command's keys are Matter's as Electron reports them, and a key after them the person's", async () => {
  const { page, keys } = guest();
  await send(page, "Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" });
  expect(keys).toEqual([
    { type: "keyDown", matter: true },
    { type: "char", matter: true },
  ]);
  expect(Effect.runSync(page.sends({ type: "keyDown" }))).toBe(false);
});

test("a press, in any frame, is Matter's only with the button and clicks its command pressed, and is told before it goes", async () => {
  const { page, answerAll, pressed } = guest();
  const pressing = send(page, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: 11,
    y: 12,
    button: "left",
    clickCount: 1,
  });
  expect(pressed()).toBe(1);
  // The person's press with another button, or a double click, is theirs.
  expect(Effect.runSync(page.claimsPress({ button: "right", clickCount: 1 }))).toBe(false);
  expect(Effect.runSync(page.claimsPress({ button: "left", clickCount: 2 }))).toBe(false);
  // Wherever it lands: a frame of another site reports it where it lands in that frame.
  expect(Effect.runSync(page.claimsPress({ button: "left", clickCount: 1 }))).toBe(true);
  // Once claimed, the same press again is the person's.
  expect(Effect.runSync(page.claimsPress({ button: "left", clickCount: 1 }))).toBe(false);
  answerAll();
  await pressing;
  // Once the command answered, nothing it expected is left over.
  const again = send(page, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: 1,
    y: 1,
    button: "left",
    clickCount: 1,
  });
  answerAll();
  await again;
  expect(Effect.runSync(page.claimsPress({ button: "left", clickCount: 1 }))).toBe(false);
  // A touch is told too; a move isn't a press.
  const touch = send(page, "Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [] });
  const move = send(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  answerAll();
  await Promise.all([touch, move]);
  expect(pressed()).toBe(3);
});

test("a command that never reached DevTools, or whose target went, stays what it is: only DevTools' own refusal is the page's", async () => {
  for (const own of ["No target available", "target closed while handling command"]) {
    const gone = new Error(own);
    await expect(send(guest(gone).page, "DOM.getContentQuads", {})).rejects.toBe(gone);
  }
});

test("a command DevTools itself refuses fails coded, for the quark to handle", async () => {
  const { page } = guest(new Error("No node with given id found"));
  await expect(send(page, "DOM.getContentQuads", { backendNodeId: 7 })).rejects.toMatchObject({
    code: "WEB_COMMAND_FAILED",
  });
});

test("a capture Electron refuses answers the coded capture failure, as one that never comes does", async () => {
  const webContents = {
    capturePage: () => Promise.reject(new Error("The session changed")),
  } as unknown as WebContents;
  const failed = await Effect.runPromise(
    Effect.flip(
      capture(webContents, { kind: "capture", rect: { x: 0, y: 0, width: 10, height: 10 } }),
    ),
  );
  expect(failed).toMatchObject({ code: "WEB_CAPTURE_TIMEOUT" });
});
