import { expect, test } from "vitest";
import { didntAnswer } from "../src/renderer/reach.ts";
import { windowPort } from "../src/renderer/window-port.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";

test("a quark's call cut off with its computer's socket answers that computer's coded failure, never an object's text", async () => {
  const bridge = {
    call: async () => {
      throw didntAnswer({ id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e", name: "studio" });
    },
    watch: async () => ({ ok: true }),
    unwatch: async () => {},
    subscribeServices: () => () => {},
  } as unknown as Pick<DesktopBridge, "call" | "watch" | "unwatch" | "subscribeServices">;
  const port = windowPort(bridge, "code", 1, () => {});
  const answer = await port.call("threads", "send", {}, new AbortController().signal);
  expect(answer).toEqual({
    ok: false,
    error: {
      code: "COMPUTER_DIDNT_ANSWER",
      message: "studio didn't answer.",
      guidance: "Check there before sending again.",
      // The socket went after the call left: it may have run.
      detail: { mayHaveRun: true },
    },
  });
  port.dispose();
});
