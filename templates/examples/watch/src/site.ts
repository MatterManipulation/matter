import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { SiteDown, SiteUnreachable } from "./service.js";

/** Replace this layer with an upstream read. Tests supply their own layer. */
export class Site extends Context.Service<
  Site,
  {
    readonly status: Effect.Effect<string, SiteDown | SiteUnreachable>;
  }
>()("@matter/example-watch/Site") {
  static readonly layer = Layer.succeed(Site, {
    status: Effect.succeed("Nothing to watch yet: edit src/site.ts."),
  });
}
