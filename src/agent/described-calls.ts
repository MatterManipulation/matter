import * as Effect from "effect/Effect";
import { makeMainAsk } from "./main-asks.ts";
import type { FromAgent, ToAgent } from "./protocol.ts";

/** Each session asks under the token its calls use, helpers included. Main
 * resolves it; neither the engine nor the tool's input supplies identity. */
export const makeCallDescriptions = Effect.map(makeMainAsk<string | undefined>(), (asked) => ({
  forSession: (token: string, send: (message: FromAgent) => void) =>
    Effect.fn("Agent.describe")((tool: string, input?: string) =>
      asked.ask((id) =>
        send({ type: "describe-call", id, token, tool, ...(input === undefined ? {} : { input }) }),
      ),
    ),
  answered: (message: Extract<ToAgent, { type: "describe-call" }>) =>
    asked.answer(message.id, message.line),
}));
