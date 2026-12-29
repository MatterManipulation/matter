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
 * The marketplaces' requests from the person's pages. A marketplace is named by its URL as listed; a
 * source to add or review is checked as a Git source is, by what it is handed to.
 */
export function registerMarketplaceIpc(answer: Answers<Marketplaces | Installer>["answer"]) {
  answer("matter.marketplaces.snapshot", () => Marketplaces.use((each) => each.snapshot));
  answer("matter.marketplaces.read", (options) =>
    Marketplaces.use((each) => Effect.asVoid(each.read(options))),
  );
  answer("matter.marketplaces.add", (source) =>
    Marketplaces.use((each) => each.add(source)).pipe(
      Effect.map((listed) => ({ ok: true as const, marketplaces: listed })),
      Effect.catch(failure),
    ),
  );
  answer("matter.marketplaces.remove", (url) =>
    Marketplaces.use((each) => each.remove(url)).pipe(
      Effect.map((listed) => ({ ok: true as const, marketplaces: listed })),
      Effect.catch(failure),
    ),
  );
  answer("matter.marketplaces.page", (url, path) =>
    Marketplaces.use((each) => each.page(url, path)).pipe(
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
