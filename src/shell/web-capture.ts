import * as Effect from "effect/Effect";
import { nativeImage, type WebContents } from "electron";
import { matterFailure } from "../sdk/coded-error.ts";
import { WEB_LIMITS, type WebCapture, type WebCommand } from "../sdk/web.ts";
import { overColor } from "./web-rules.ts";

class WebCaptureTimeout extends matterFailure<WebCaptureTimeout>()("WEB_CAPTURE_TIMEOUT", {
  message: "The page's picture didn't come in time.",
  guidance: "Try again.",
  agentGuidance:
    "A page no window draws gives no picture: draw its WebSurface, with outOfSight where it shouldn't show.",
}) {}

/** A picture of a surface's page (`WebCapture`), from what its window draws,
 * the page not told it is shown; a window that draws nothing, covered by
 * other apps, times out on the Clock, as does a page no place draws, and a
 * capture Electron refuses fails the same. Bounded in time and size. */
export const capture = Effect.fn("capture")(function* (
  guest: WebContents,
  { rect, background }: Extract<WebCommand, { kind: "capture" }>,
) {
  // One Electron refuses (its page's session changed, say) never comes either.
  const taken = yield* Effect.tryPromise({
    try: () => guest.capturePage(rect, { stayHidden: true }),
    catch: () => new WebCaptureTimeout(),
  }).pipe(
    Effect.timeoutOrElse({
      duration: WEB_LIMITS.captureMs,
      orElse: () => Effect.fail(new WebCaptureTimeout()),
    }),
  );
  const { width, height } = taken.getSize();
  const scale = Math.min(1, WEB_LIMITS.captureSide / Math.max(width, height, 1));
  const scaled =
    scale < 1
      ? taken.resize({ width: Math.round(width * scale), height: Math.round(height * scale) })
      : taken;
  const image = background
    ? nativeImage.createFromBitmap(overColor(scaled.toBitmap(), background), scaled.getSize())
    : scaled;
  const size = image.getSize();
  return {
    data: image.toPNG().toString("base64"),
    width: size.width,
    height: size.height,
  } satisfies WebCapture;
});
