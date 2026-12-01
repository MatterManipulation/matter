import * as Effect from "effect/Effect";
import { type SiteFetch, SiteUnreached } from "../src/updates/site.ts";

/** A test's fetch API, wrapped at the same boundary as MatterSite's network call. */
export const fetching =
  (
    get: (
      url: string,
      init: { headers?: Record<string, string>; signal: AbortSignal },
    ) => Promise<Response>,
  ): SiteFetch =>
  (url, init) =>
    Effect.tryPromise({
      try: (signal) => get(url, { ...init, signal }),
      catch: (cause) => new SiteUnreached({ cause }),
    });
