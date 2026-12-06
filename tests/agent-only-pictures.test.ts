import { createHash } from "node:crypto";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { keepToolImages } from "../src/home/tool-images.ts";
import { agentOnlyPictures } from "../src/quark-host/call-parts.ts";
import { MATTER_SERVER } from "../src/sdk/matter-names.ts";
import { runQuark } from "../src/testing/index.ts";
import { sessionHarness } from "./session-harness.ts";
import { tempFolder } from "./temp-folder.ts";

const SCREENSHOT = "matter_greeter_screenshot";
const idOf = (base64: string) =>
  createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");

it.live(
  "a picture for the agent alone reaches the model, and the conversation keeps and draws none of it",
  () =>
    Effect.gen(function* () {
      // The greeter attaches a picture for the person and one for its agent alone.
      const quark = yield* runQuark({ folder: "tests/fixtures/greeter" });
      const answer = yield* quark.agent.mcp(SCREENSHOT);
      const pictures = answer.content.flatMap((block) =>
        block.type === "image" ? [block.data] : [],
      );
      // The model's content has both, the agent's marked as MCP marks one for the model.
      expect(pictures).toEqual(["iVBORw0KGgo=", "iVBORw0KGgoB"]);
      expect(answer.content.at(-1)).toMatchObject({ annotations: { audience: ["assistant"] } });
      const withheld = agentOnlyPictures(answer);
      expect(withheld).toEqual([idOf("iVBORw0KGgoB")]);

      // Main tells the conversation before its agent has the answer; the
      // engine then reports the call with both pictures, as Claude does.
      const folder = yield* Effect.promise(() => tempFolder("agent-only-pictures"));
      const h = yield* sessionHarness(
        {},
        {
          deps: {
            keepImages: (images, kept) => keepToolImages(folder, images, () => {}, kept),
          },
        },
      );
      yield* h.session.send({ text: "Check your work" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* h.session.withhold(withheld);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "t1",
        report: {
          title: `mcp__matter__${SCREENSHOT}`,
          mcp: { server: MATTER_SERVER, tool: SCREENSHOT },
          status: "completed",
          images: pictures.map((base64) => ({ base64 })),
        },
      });
      yield* h.finish(c, p.turn);
      // Its record names only the person's picture: the transcript draws it alone.
      const call = h.of("tool").find((entry) => entry.id === toolEntryId("fake-1", "t1"));
      expect(call?.images).toEqual([{ id: idOf("iVBORw0KGgo="), type: "image/png" }]);
    }),
);
