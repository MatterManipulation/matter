import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { NotDelivered } from "./service.js";

/** Where messages go, as a service, so a test stands in for it. */
export class Postman extends Context.Service<
  Postman,
  { readonly deliver: (message: { to: string; text: string }) => Effect.Effect<void, NotDelivered> }
>()("example-outbox/Postman") {
  static readonly layer = Layer.succeed(Postman, { deliver: () => Effect.void });
}
