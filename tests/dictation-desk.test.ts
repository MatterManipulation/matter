import { randomUUID } from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { WebContents } from "electron";
import { DictationDesk } from "../src/server/dictation-desk.ts";
import { dictationHalves } from "./desk-link-fake.ts";

it.effect("the shell writes only into the field it marked for that take, and only once", () =>
  Effect.gen(function* () {
    const written: string[] = [];
    const frame = {
      processId: 1,
      routingId: 2,
      detached: false,
      executeJavaScript: async (code: string) => {
        if (code.startsWith("(function markField")) return "text";
        written.push(code);
        return "written";
      },
    };
    const contents = { focusedFrame: frame, isDestroyed: () => false } as unknown as WebContents;
    const context = yield* Layer.build(
      dictationHalves(
        {
          microphone: {
            status: Effect.succeed("granted"),
            ask: Effect.succeed(true),
            settings: Effect.void,
          },
          mac: true,
        },
        () => contents,
      ),
    );
    const desk = Context.get(context, DictationDesk);
    // The mic gives the shell its field.
    yield* desk.toggle;
    const [marked, other] = [randomUUID(), randomUUID()];
    expect(yield* desk.write(marked, "before its mark")).toBe("moved");
    expect(yield* desk.mark(marked, true)).toBe("text");
    expect(yield* desk.write(other, "another take's words")).toBe("moved");
    expect(yield* desk.write(marked, "fix the login test")).toBe("written");
    expect(yield* desk.write(marked, "a second time")).toBe("moved");
    expect(written).toHaveLength(1);
  }),
);
