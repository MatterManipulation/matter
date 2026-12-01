import { expect, test } from "vitest";
import { belowFloor } from "../src/renderer/floor.ts";

const webView = (chrome: number) =>
  `Mozilla/5.0 (Linux; Android 13; SM-G981B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/${chrome}.0.5563.116 Mobile Safari/537.36`;
const iPhone = (major: number, minor: number) =>
  `Mozilla/5.0 (iPhone; CPU iPhone OS ${major}_${minor} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148`;

test("below the floor, a phone's web view is told what to update, with the version found", () => {
  // The dev phone's WebView: below `@scope`, every quark's styles were dropped.
  expect(belowFloor(webView(111))).toEqual({
    code: "MATTER_WEB_VIEW_TOO_OLD",
    message: "Matter can't run here yet",
    guidance:
      "Update Android System WebView in the Play Store: this phone has version 111, and Matter needs 118.",
  });
  expect(belowFloor(iPhone(17, 3))?.guidance).toBe(
    "Update iOS in Settings → General → Software Update: this iPhone has iOS 17.3, and Matter needs 17.4.",
  );
});

test("at the floor or above, and any engine whose version can't be read that has what the page needs, the page runs", () => {
  expect(belowFloor(webView(118))).toBeNull();
  expect(belowFloor(webView(131))).toBeNull();
  expect(belowFloor(iPhone(17, 4))).toBeNull();
  expect(belowFloor(iPhone(18, 0))).toBeNull();
  // Matter's own window: Electron's Chrome.
  expect(
    belowFloor(
      "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Matter/1.0 Chrome/140.0.0.0 Electron/38.0.0 Safari/537.36",
    ),
  ).toBeNull();
  expect(
    belowFloor(
      "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
      () => false,
    ),
  ).toBeNull();
});

test("a browser below it says to update the browser, Chrome or Safari by its version", () => {
  expect(
    belowFloor(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/117.0.0.0 Safari/537.36",
    )?.guidance,
  ).toBe("Update this browser: it is version 117, and Matter needs Chrome 118.");
  expect(
    belowFloor(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Safari/605.1.15",
    )?.guidance,
  ).toBe("Update Safari: it is version 17.3, and Matter needs 17.4.");
  expect(
    belowFloor(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    ),
  ).toBeNull();
});

const firefox = (version: number) =>
  `Mozilla/5.0 (X11; Linux x86_64; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;

test("a browser the floor doesn't name is checked for what the page needs, and told to update when it lacks any", () => {
  // Firefox 115: no Object.groupBy, no AbortSignal.any, no @scope.
  expect(belowFloor(firefox(115), () => true)).toEqual({
    code: "MATTER_WEB_VIEW_TOO_OLD",
    message: "Matter can't run here yet",
    guidance: "Update this browser: it is older than Matter needs.",
  });
  // One that has them all runs.
  expect(belowFloor(firefox(140), () => false)).toBeNull();
  // A named engine keeps its version rule, whatever is checked.
  expect(belowFloor(webView(131), () => true)).toBeNull();
});
