import { expect, test } from "vitest";
import { type Runtime, showing, viewFailure } from "../src/renderer/quark-runtime.tsx";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { arrivedMatterFailure, NotListed } from "../src/sdk/failures.ts";

const quark = (status: QuarkDescriptor["status"], error?: string) =>
  ({
    installation: "inst-p",
    manifest: { id: "pages", title: "Pages" },
    enabled: true,
    status,
    ...(error ? { error } : {}),
    source: { kind: "folder", path: "/quarks/pages" },
  }) as unknown as QuarkDescriptor;
const loaded = { phase: "unavailable", ui: {} } as unknown as Runtime;

test("a quark Matter is building again waits, whatever its old UI did, and says why a failed build stops it", () => {
  const view = { mode: "view", window: "w1" } as const;
  const rebuilding = {
    ...quark("unavailable", "Another Matter built it, and Matter is building it again"),
    rebuild: {},
  } as QuarkDescriptor;
  const failedFetch = { phase: "error", error: "Failed to fetch the module" } as Runtime;
  expect(showing(rebuilding, undefined, view)).toEqual({ kind: "loading", wait: "building" });
  expect(showing(rebuilding, failedFetch, view)).toEqual({ kind: "loading", wait: "building" });
  expect(showing(rebuilding, failedFetch, { mode: "settings" }).kind).toBe("loading");
  // The person reads why as Matter put it; a build's report never shows.
  const failed = {
    ...rebuilding,
    error: "It didn't build",
    rebuild: {
      failed: {
        code: "QUARK_BUILD_FAILED",
        message: "The build failed",
        report: "error TS2322 at src/index.ts",
      },
    },
  } as QuarkDescriptor;
  expect(showing(failed, undefined, view)).toEqual({
    kind: "unavailable",
    heading: expect.any(String),
    reason: "It didn't build",
    broken: true,
  });
  const needs = {
    ...rebuilding,
    error: "It needs Infrastructure",
    rebuild: { failed: { code: "PROVIDER_MISSING", message: "It needs Infrastructure" } },
  } as QuarkDescriptor;
  expect(showing(needs, undefined, view)).not.toHaveProperty("report");
});

test("a quark's windows and settings pages alike wait while it starts or stops on its way to starting again, and say why while it can't run", () => {
  for (const surface of [{ mode: "settings" }, { mode: "view", window: "w1" }] as const) {
    expect(showing(quark("starting"), loaded, surface)).toEqual({
      kind: "loading",
      wait: "starting",
    });
    expect(showing(quark("stopping"), loaded, surface)).toEqual({
      kind: "loading",
      wait: "starting",
    });
    expect(showing(quark("failed", "It crashed"), loaded, surface)).toMatchObject({
      kind: "unavailable",
      reason: "It crashed",
      broken: true,
    });
  }
});

test("a window whose view failed offers Reload window, unless drawing it again would fail the same way", () => {
  const ui = { url: "pages.js" } as Runtime["ui"] & object;
  const ready = { ...quark("ready"), rendererUrl: "pages.js", run: 1 } as QuarkDescriptor;
  const shown = (error: Error) =>
    showing(
      ready,
      { phase: "ready", ui, run: 1, failedViews: { w1: viewFailure(error, null) } },
      { mode: "view", window: "w1" },
    );
  expect(shown(new Error("drew wrong"))).toMatchObject({ kind: "unavailable", reload: "view" });
  // What its quark doesn't have is as absent the next time it is drawn.
  for (const lacking of [
    new NotListed({ field: "settings", key: "compact" }),
    arrivedMatterFailure({ code: "UNKNOWN_STATE", message: "The quark doesn't offer that data." }),
  ]) {
    const card = shown(lacking);
    expect(card).toMatchObject({ kind: "unavailable", broken: true, detail: lacking.message });
    expect(card).not.toHaveProperty("reload");
  }
});
