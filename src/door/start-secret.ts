import { randomBytes } from "node:crypto";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/**
 * The start-up secret: 32 random bytes made as Matter starts and held only
 * in memory, given to the listener and to the shell's `app://` handler as
 * each is made. The listener answers a route only to a request that carries
 * it as its bearer token. It reads as `<redacted>` however it is logged or
 * written, so it reaches no log, no failure's words and no page.
 */
export class StartSecret extends Context.Service<StartSecret, Redacted.Redacted<string>>()(
  "@matter/StartSecret",
) {
  static readonly layer = Layer.sync(StartSecret, () =>
    Redacted.make(randomBytes(32).toString("base64url"), { label: "start-up secret" }),
  );
}

/** The `authorization` header that carries `secret`. */
export const bearer = (secret: StartSecret["Service"]): string =>
  `Bearer ${Redacted.value(secret)}`;
