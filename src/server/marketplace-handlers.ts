import * as Effect from "effect/Effect";
import type { Answers } from "../door/dispatch.ts";
import { Installer } from "../installer/installer.ts";
import { Marketplaces } from "../installer/marketplaces.ts";
import type { QuarkReviewResult } from "../sdk/desktop.ts";
import { failureAccount, problemOf } from "../sdk/errors.ts";

/** The person reads a failure's plain line; Matter's log keeps all of it. */
const failure = (error: unknown) =>
  Effect.as(Effect.logError(`A marketplace request failed: ${failureAccount(error)}`), {
    ok: false as const,
    problem: problemOf(error),
  });

/**
 * The Marketplace window's native requests, answered only to Matter's own page
 * in the main frame (`answer`). A marketplace is named by its URL as listed; a
 * source to add or review is checked as a Git source is, by what it is handed to.
 */
export function registerMarketplaceIpc(answer: Answers<Marketplaces | Installer>["answer"]) {
  const marketplaces = <A, E, R>(
    use: (marketplaces: Marketplaces["Service"]) => Effect.Effect<A, E, R>,
  ) => Marketplaces.use(use);
  answer("matter.marketplaces.snapshot", () => marketplaces((each) => each.snapshot));
  answer("matter.marketplaces.read", (options) =>
    marketplaces((each) => {
      const { url, again } = options ?? {};
      return Effect.asVoid(
        each.read({
          ...(url !== undefined ? { url } : {}),
          ...(again !== undefined ? { again } : {}),
        }),
      );
    }),
  );
  answer("matter.marketplaces.add", (source) =>
    marketplaces((each) => each.add(source)).pipe(
      Effect.map((listed) => ({ ok: true as const, marketplaces: listed })),
      Effect.catch(failure),
    ),
  );
  answer("matter.marketplaces.remove", (url) =>
    marketplaces((each) => each.remove(url)).pipe(
      Effect.map((listed) => ({ ok: true as const, marketplaces: listed })),
      Effect.catch(failure),
    ),
  );
  answer("matter.marketplaces.page", (url, path) =>
    marketplaces((each) => each.page(url, path)).pipe(
      Effect.map((page) => ({ ok: true as const, page })),
      Effect.catch(failure),
    ),
  );
  answer("matter.marketplaces.prepare", (source) =>
    Installer.use((installer) => installer.prepare(source)).pipe(
      Effect.map((review): QuarkReviewResult => ({ ok: true, review })),
      Effect.catch(failure),
    ),
  );
}
