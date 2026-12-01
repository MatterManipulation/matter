import { access, rm } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { expect, test, vi } from "vitest";
import { launchPi } from "../src/agent/drivers/pi-launch.ts";

const fault = vi.hoisted(() => ({ folder: "" }));
vi.mock("node:fs/promises", async (actual) => {
  const fs = await actual<typeof import("node:fs/promises")>();
  return {
    ...fs,
    mkdtemp: async (...args: Parameters<typeof fs.mkdtemp>) => {
      const folder = await fs.mkdtemp(...args);
      fault.folder = String(folder);
      return folder;
    },
    writeFile: async () => {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    },
  };
});

test("a failed gate-file write removes the Pi folder it already acquired", async () => {
  try {
    await expect(
      Effect.runPromise(
        Effect.scoped(
          launchPi(
            {
              binary: "/pi",
              version: "1.5.0",
              env: {},
              launcher: { launch: () => Effect.die("Pi must not start without its gate") },
            },
            { args: [], folder: "/work" },
          ),
        ),
      ),
    ).rejects.toMatchObject({
      _tag: "ENGINE_START_FAILED",
      cause: { code: "ENOSPC" },
    });
    expect(fault.folder).not.toBe("");
    await expect(access(fault.folder)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    if (fault.folder) await rm(fault.folder, { recursive: true, force: true });
  }
});
