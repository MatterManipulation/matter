import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { InstalledQuark } from "../home/registry.ts";
import { sourceText } from "../home/registry.ts";
import type { Installer } from "../installer/installer.ts";
import type { Marketplaces } from "../installer/marketplaces.ts";
import type { MarketplaceReplyFor } from "../quark-host/ports.ts";
import { matchesAll, searchWords } from "../renderer/search.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { MATTER_REQUESTER } from "../sdk/confirmations.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { kitStanding } from "../sdk/kit-version.ts";
import {
  listedSource,
  type MarketplaceQuarkView,
  type MarketplacesSnapshot,
  type MarketplaceView,
  samePlace,
} from "../sdk/marketplace.ts";
import {
  type ListedQuark,
  MARKETPLACE_PAGE_SIZE,
  type MarketplaceAddInput,
  type MarketplaceRemoveInput,
  type MarketplaceReply,
  type MarketplaceRequest,
  type MarketplacesInput,
} from "../sdk/marketplace-requests.ts";
import type { GitSourceInput } from "../sdk/quark-installs.ts";
import { type AskContext, personDecides } from "./agent-asks.ts";
import { envelopeOf } from "./agent-envelope.ts";

/** A quark's source that names no marketplace as listed. */
class MarketplaceUnknown extends matterFailure<MarketplaceUnknown>()("MARKETPLACE_UNKNOWN", {
  fields: { url: Schema.String },
  message: ({ url }) => `No listed marketplace has a quark from ${url}`,
  guidance: "Choose the quark again from a listed marketplace.",
  agentGuidance: `Give a quark's \`source\` exactly as matter_marketplaces lists it.`,
}) {
  // Its address is in its words; the envelope carries no detail, as before.
  get detail() {
    return undefined;
  }
}

/** A problem as an agent reads it: its code, what happened, and what to do,
 * its own step where it has one, else the person's. */
const told = ({ code, message, guidance, agentGuidance }: Problem) => {
  const next = agentGuidance ?? guidance;
  return { ...(code ? { code } : {}), message, ...(next ? { guidance: next } : {}) };
};

/**
 * Matter's marketplace tools as main answers them, what the Marketplace window
 * does: listing the marketplaces and their quarks, from what was read
 * (reading what wasn't yet); a quark's page; and adding or removing a
 * marketplace once the person accepts it in Matter's own dialog. Installing a
 * listed quark is matter_quark_install's. Whether a quark is installed, has an
 * update or has its ID taken comes from the installed quarks at the moment asked.
 */
export function agentMarketplaces(deps: {
  marketplaces: Marketplaces["Service"];
  installer: Pick<Installer["Service"], "check">;
  /** Every installed quark, on or off. */
  installed: Effect.Effect<readonly InstalledQuark[]>;
}) {
  const listed = (
    view: MarketplaceView,
    entry: MarketplaceQuarkView,
    installed: readonly InstalledQuark[],
  ): ListedQuark => {
    const source = listedSource(view, entry);
    if ("problem" in entry)
      return {
        marketplace: view.url,
        source,
        problem: entry.problem,
        ...(entry.code ? { code: entry.code } : {}),
      };
    // The listed ID installed from this very place: a quark the place held
    // before, under an ID it no longer has, isn't this one.
    const elsewhere = installed.find((quark) => quark.manifest.id === entry.quark.id);
    const here =
      elsewhere?.source.kind === "git" && samePlace(elsewhere.source, source)
        ? elsewhere
        : undefined;
    // Its folder at the commit read is not the one installed, if any.
    const changed = !here || (here.source.kind === "git" && here.source.tree !== entry.tree);
    // Written for a newer kit than this Matter's: nothing to install or update to.
    const newer = changed && kitStanding(entry.quark) === "newer";
    const update = here !== undefined && changed && !newer;
    return {
      marketplace: view.url,
      id: entry.quark.id,
      title: entry.quark.title,
      description: entry.quark.summary,
      ...(entry.quark.platforms ? { platforms: entry.quark.platforms } : {}),
      source,
      ...(here ? { installed: true } : {}),
      ...(update ? { update: true } : {}),
      ...(newer ? { needsNewerMatter: true } : {}),
      ...(!here && elsewhere ? { installedFrom: sourceText(elsewhere.source) } : {}),
    };
  };

  /** The quarks installed from a marketplace whose read no longer lists them. */
  const gone = (view: MarketplaceView, installed: readonly InstalledQuark[]): ListedQuark[] => {
    if (view.read.state !== "read") return [];
    const places = view.read.quarks.map((entry) => listedSource(view, entry));
    return installed.flatMap(({ source, ...quark }) =>
      source.kind === "git" &&
      (source.url === view.url ||
        (source.list?.url === view.url && source.list.ref === view.ref)) &&
      !places.some((place) => samePlace(place, source))
        ? [
            {
              marketplace: view.url,
              id: quark.manifest.id,
              title: quark.manifest.title,
              source: {
                url: source.url,
                ...(source.path ? { path: source.path } : {}),
                ...(source.list ? { list: source.list } : {}),
              },
              installed: true,
              gone: true,
            },
          ]
        : [],
    );
  };

  const list = Effect.fn("AgentMarketplaces.list")(function* (
    request: MarketplacesInput,
  ): Effect.fn.Return<
    MarketplaceReplyFor<"list">,
    Effect.Error<ReturnType<typeof deps.marketplaces.read>>
  > {
    const { marketplace, search, page = 1, refresh } = request;
    const only = marketplace === undefined ? {} : { url: marketplace };
    const snapshot = refresh
      ? (yield* Effect.all(
          [deps.marketplaces.read({ ...only, again: true }), deps.installer.check],
          { concurrency: "unbounded" },
        ))[0]
      : yield* deps.marketplaces.read(only);
    const views = snapshot.marketplaces.filter(
      (view) => marketplace === undefined || view.url === marketplace,
    );
    const marketplaces = views.map((view) => ({
      url: view.url,
      ...(view.name ? { name: view.name } : {}),
      ...(view.description ? { description: view.description } : {}),
      official: view.official,
      state: view.read.state,
      ...(view.read.state === "failed"
        ? { problem: told(view.read.problem) }
        : view.problem
          ? {
              problem: {
                code: "MARKETPLACE_MANIFEST_INVALID",
                message: view.problem,
                guidance: "Fix marketplace.json at the repository's root, then publish again.",
              },
            }
          : {}),
      ...(view.read.state === "read" ? { quarks: view.read.quarks.length } : {}),
    }));
    const problem = snapshot.problem ? { problem: told(snapshot.problem) } : {};
    // The marketplaces alone, until their quarks are asked for.
    if (marketplace === undefined && search === undefined && request.page === undefined)
      return { ok: true, marketplaces, ...problem };
    const installed = yield* deps.installed;
    const words = searchWords(search ?? "");
    const quarks = views
      .flatMap((view) =>
        view.read.state === "read"
          ? [
              ...view.read.quarks.map((entry) => listed(view, entry, installed)),
              ...gone(view, installed),
            ]
          : [],
      )
      .filter((quark) => matchesAll(words, quark.title, quark.description, quark.problem));
    const pages = Math.max(1, Math.ceil(quarks.length / MARKETPLACE_PAGE_SIZE));
    const start = (page - 1) * MARKETPLACE_PAGE_SIZE;
    return {
      ok: true,
      marketplaces,
      ...problem,
      quarks: quarks.slice(start, start + MARKETPLACE_PAGE_SIZE),
      page,
      pages,
    };
  });

  /** A listed quark's page, from its marketplace as last read, or read again
   * with `refresh`: the source must be one a marketplace lists, branch
   * included: a folder of a marketplace, or a repository a list names. */
  const page = Effect.fn("AgentMarketplaces.page")(function* (
    { url, ref, path, list }: GitSourceInput,
    refresh: boolean,
  ) {
    const lister = (snapshot: MarketplacesSnapshot) =>
      list !== undefined
        ? snapshot.marketplaces.find((view) => view.url === list.url && view.ref === list.ref)
        : snapshot.marketplaces.find(
            (view) =>
              view.url === url ||
              (view.read.state === "read" &&
                view.read.quarks.some((entry) => entry.url !== undefined && entry.url === url)),
          );
    // Its marketplace alone is read when it is known; a list's quark is
    // found once the lists not read yet are.
    const known =
      lister(yield* deps.marketplaces.snapshot) ?? lister(yield* deps.marketplaces.read());
    const read =
      known &&
      lister(
        yield* deps.marketplaces.read({ url: known.url, ...(refresh ? { again: true } : {}) }),
      );
    // A list's repository is read on its default branch, or at the commit its pin names.
    const entry =
      read?.read.state === "read"
        ? read.read.quarks.find((each) => each.url === url && each.folder === path)
        : undefined;
    const listed = read && entry ? listedSource(read, entry) : undefined;
    const matches =
      read &&
      (read.url === url
        ? list === undefined && read.ref === ref
        : listed !== undefined &&
          listed.ref === ref &&
          (list === undefined ||
            (listed.list
              ? listed.list.url === list.url && listed.list.ref === list.ref
              : read.official && list.url === read.url && list.ref === undefined)));
    if (!matches) return yield* new MarketplaceUnknown({ url });
    return { ok: true as const, ...(yield* deps.marketplaces.page(url, path)) };
  });

  const add = Effect.fn("AgentMarketplaces.add")(function* (
    { url, ref }: MarketplaceAddInput,
    context: AskContext,
  ) {
    const refusal = yield* personDecides(
      {
        title: "Add a marketplace?",
        summary: "Lists its quarks in the Marketplace without installing them.",
        rows: [
          { label: "Address", value: url },
          ...(ref ? [{ label: "Branch or tag", value: ref }] : []),
        ],
        confirmLabel: "Add",
      },
      `adding ${url}`,
      MATTER_REQUESTER,
      context,
    );
    if (refusal) return refusal;
    // Exactly the address and branch the dialog showed.
    yield* deps.marketplaces.add({ url, ...(ref ? { ref } : {}) });
    return { ok: true as const, added: url };
  });

  const remove = Effect.fn("AgentMarketplaces.remove")(function* (
    { url }: MarketplaceRemoveInput,
    context: AskContext,
  ) {
    // Refused before the person is asked: Matter's own stays, and an unknown
    // one is nothing to ask about.
    const { ref } = yield* deps.marketplaces.removable(url);
    const name = (yield* deps.marketplaces.snapshot).marketplaces.find(
      (each) => each.url === url,
    )?.name;
    const refusal = yield* personDecides(
      {
        title: "Remove a marketplace?",
        summary: "Its quarks stay installed.",
        rows: [
          ...(name ? [{ label: "Name", value: name }] : []),
          { label: "Address", value: url },
          ...(ref ? [{ label: "Branch", value: ref }] : []),
        ],
        confirmLabel: "Remove",
      },
      `removing ${url}`,
      MATTER_REQUESTER,
      context,
    );
    if (refusal) return refusal;
    // Exactly the marketplace the dialog showed.
    yield* deps.marketplaces.remove(url, { ref });
    return { ok: true as const, removed: url };
  });

  /** A coded failure as the agent reads it; anything else is a bug. */
  const asReply = <Reply extends MarketplaceReply, E, R>(asked: Effect.Effect<Reply, E, R>) =>
    asked.pipe(
      Effect.catch((failure) => {
        const reply = envelopeOf(problemOf(failure));
        return reply ? Effect.succeed(reply as Reply) : Effect.die(failure);
      }),
    );
  return <R extends MarketplaceRequest>(
    request: R,
    context: AskContext,
  ): Effect.Effect<
    MarketplaceReplyFor<R["action"]>,
    never,
    Effect.Services<ReturnType<typeof add>>
  > => {
    const run: Effect.Effect<
      MarketplaceReply,
      never,
      Effect.Services<ReturnType<typeof add>>
    > = (() => {
      switch (request.action) {
        case "list":
          return asReply(list(request));
        case "page":
          return asReply(page(request.source, request.refresh === true));
        case "add":
          return asReply(add(request, context));
        case "remove":
          return asReply(remove(request, context));
      }
    })();
    return Effect.map(run, (reply) => reply as MarketplaceReplyFor<R["action"]>);
  };
}
