// The shell's answer to a preload's ask for its page's ticket, on Node: who
// is given one, and what it is given.
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { ticketAnswer } from "../src/shell/matter-window.ts";
import { trustedSender } from "../src/shell/trust.ts";

const mainFrame = { url: "app://matter/index.html" };
const webContents = { mainFrame };
const page = { sender: webContents, senderFrame: mainFrame };
const trusted = trustedSender(() => ({ webContents }));
const known = () => ({ door: "ws://127.0.0.1:1", windowState: { fullScreen: true } });

it.effect(
  "a sender other than Matter's own page in the main frame is answered none, and the server isn't asked",
  () =>
    Effect.gen(function* () {
      let asked = 0;
      const answer = ticketAnswer(
        trusted,
        Effect.sync(() => `ticket-${++asked}`),
        known,
      );
      expect(yield* answer({ ...page, sender: { mainFrame } }), "another window").toBeNull();
      expect(
        yield* answer({ ...page, senderFrame: { url: mainFrame.url } }),
        "a subframe",
      ).toBeNull();
      expect(yield* answer({ ...page, senderFrame: null }), "a frame that is gone").toBeNull();
      expect(asked).toBe(0);
      // Matter's own page is given the ticket the server issued for its ask.
      expect(yield* answer(page)).toEqual({ ...known(), ticket: "ticket-1" });
      expect(asked).toBe(1);
    }),
);

it.effect("an ask the server refused, or that found no server, is answered none", () =>
  Effect.gen(function* () {
    const answer = ticketAnswer(
      trusted,
      Effect.fail(matterFailureOf({ code: "DOOR_CLOSED", message: "Matter's connection closed" })),
      known,
    );
    expect(yield* answer(page)).toBeNull();
  }),
);
