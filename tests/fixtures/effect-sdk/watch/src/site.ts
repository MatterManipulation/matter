import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SiteDown, SiteUnreachable } from "./service.js";

/** The upstream, as a service, so a test stands in for it. */
export class Site extends Context.Service<
  Site,
  { readonly status: Effect.Effect<string, SiteDown | SiteUnreachable> }
>()("example-watch/Site") {
  static readonly layer = Layer.succeed(Site, {
    status: Effect.tryPromise({
      try: (signal) => fetch("https://example.com", { signal }),
      catch: (cause) => new SiteUnreachable({ cause }),
    }).pipe(
      Effect.filterOrFail(
        (response) => response.ok,
        (response) => new SiteDown({ status: response.status }),
      ),
      Effect.as("Up"),
    ),
  });
}
