import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { checkedParts } from "../src/quark-host/call-parts.ts";
import { runQuark } from "../src/testing/index.ts";
import { Greeter } from "./fixtures/greeter/src/service.ts";

it.live(
  "an agent reads the value then attachments in order; direct calls read only the value",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder: "tests/fixtures/greeter" });
      const result = yield* quark.agent.mcp("matter_greeter_screenshot");
      expect(result.content).toEqual([
        { type: "text", text: "value" },
        { type: "text", text: "caption" },
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
        {
          type: "image",
          data: "iVBORw0KGgoB",
          mimeType: "image/png",
          annotations: { audience: ["assistant"] },
        },
      ]);
      expect(yield* quark.agent.call(Greeter.screenshot)).toBe("value");
      expect(yield* quark.call(Greeter.screenshot)).toBe("value");
    }),
);
it.live("a quark cannot attach a gluon kind it does not offer, whoever calls", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/greeter" });
    expect((yield* Effect.flip(quark.agent.call(Greeter.unknownGluon)))._tag).toBe("INVALID_INPUT");
    // A window's call drops the parts, and meets the same limits.
    expect((yield* Effect.flip(quark.call(Greeter.unknownGluon)))._tag).toBe("INVALID_INPUT");
  }),
);

it("an unsupported attached image (such as SVG) says the kind Matter does not carry", () => {
  const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64");
  let thrown: unknown;
  try {
    checkedParts([{ image: svg, mimeType: "image/svg+xml" }], {
      manifest: { id: "probe", title: "Probe" } as never,
    });
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toMatchObject({
    code: "UNSUPPORTED_IMAGE",
    message: "The tool returned a picture of a kind Matter doesn't carry (image/svg+xml).",
  });
});
