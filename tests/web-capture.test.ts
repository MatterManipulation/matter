import * as Effect from "effect/Effect";
import type { WebContents } from "electron";
import { expect, test } from "vitest";
import { capture } from "../src/shell/web-capture.ts";

test("a capture Electron refuses answers the coded capture failure, as one that never comes does", async () => {
  const guest = {
    capturePage: () => Promise.reject(new Error("The session changed")),
  } as unknown as WebContents;
  const failed = await Effect.runPromise(
    Effect.flip(capture(guest, { kind: "capture", rect: { x: 0, y: 0, width: 10, height: 10 } })),
  );
  expect(failed).toMatchObject({ code: "WEB_CAPTURE_TIMEOUT" });
});
