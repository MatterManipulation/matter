import { useAtomValue } from "@effect/atom-react/Hooks";
import {
  Button,
  FieldRow,
  ListState,
  ModalBackdrop,
  ModalPanel,
  Pill,
  ProblemNotice,
  SearchField,
  SidebarLayout,
  TextField,
  Tooltip,
} from "@matter/ui";
import { ConversationMarkdown } from "@matter/ui/host";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type {
  DesktopBridge,
  GitSourceView,
  InstalledQuarkSummary,
  QuarkSummary,
} from "../sdk/desktop.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { kitStanding } from "../sdk/kit-version.ts";
import {
  listedSource,
  type MarketplacePage,
  type MarketplaceQuarkView,
  type MarketplaceView,
  samePlace,
} from "../sdk/marketplace.ts";
import { platformsLabel, type QuarkPlatform } from "../sdk/quark-platforms.ts";
import type { QuarkChangeResult } from "../server/quark-changes.ts";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { WaitingLine } from "../ui/waiting.tsx";
import { marketplaceActions } from "./marketplace-actions.ts";
import { NavIcon } from "./nav-icon.tsx";
import { canAskToFix, fixRequest, QuarkProblem } from "./QuarkProblem.tsx";
import { QuarkBuildProgress } from "./QuarksPanel.tsx";
import { ReviewCard, useReview } from "./ReviewCard.tsx";
import { matchesAll, searchWords } from "./search.ts";
import { useComputerId } from "./shell/connection.tsx";
import {
  marketplacesAtom,
  marketplacesUnreadAtom,
  quarkChangesAtom,
  quarkChangesUnreadAtom,
} from "./shell/facts.ts";
import { SidebarPicks } from "./sidebar-picks.tsx";

/** What a marketplace is called: "Matter" for Matter's own, its creator's
 * name for any other, never its address. */
/** A marketplace's name, or, until it has one (unread, or none given), where
 * it is, as the person typed it, less the scheme and a trailing `.git`. */
const nameOf = (market: MarketplaceView) =>
  market.name ?? market.url.replace(/^[a-z][\w+.-]*:\/\//i, "").replace(/(\.git)?\/*$/, "");
/** What stands in for an icon a creator didn't give: the name's first letter. */
/** Its first letter or digit: an address's leading slash is no initial. */
const initialOf = (name: string) =>
  [...name].find((char) => /[\p{L}\p{N}]/u.test(char))?.toUpperCase() ?? "";
/** What a person reads of a quark, or a marketplace, whose description this
 * Matter can't read: written wrong, or for a newer Matter. What's wrong is
 * for agents (`matter_marketplaces`). */
const PUBLISHER_FIX = {
  message: "Matter can't read this quark's listing. It may need a newer Matter.",
};
const MARKETPLACE_FIX = {
  message: "Matter can't read this marketplace's listing. It may need a newer Matter.",
};
const GIT_ACCESS = new Set(["GIT_UNAVAILABLE", "GIT_AUTH", "GIT_HOST_KEY", "GIT_REPO_NOT_FOUND"]);
/** A listed quark's key: where it installs from, a repository and a folder in it. */
const entryKey = ({ url, path }: { url: string; path?: string }) => JSON.stringify([url, path]);

type Loaded<T> =
  | { state: "loading" }
  | { state: "ready"; value: T }
  | { state: "failed"; problem: Problem };

type Pending =
  | { kind: "review"; key: string }
  | { kind: "reload" | "remove"; url: string }
  | { kind: "add" }
  | { kind: "install"; quark: string; title: string };

/** Matter's marketplaces share main's live snapshots. Local state holds only
 * navigation and the request the person is waiting for, never install state. */
export function MarketplaceWindow({
  marketplaces,
  quarks,
  platform,
  onOpen,
  onAsk,
  openExternal,
}: {
  marketplaces: DesktopBridge["marketplaces"];
  quarks: DesktopBridge["quarks"];
  /** The system Matter runs on, as Node names it. */
  platform: string;
  onOpen(id: string): void;
  onAsk(draft: string): void;
  openExternal(url: string): void;
}) {
  const computer = useComputerId();
  const snapshot = useAtomValue(marketplacesAtom(computer));
  const marketsUnread = useAtomValue(marketplacesUnreadAtom(computer));
  const installed = useAtomValue(quarkChangesAtom(computer));
  const unread = useAtomValue(quarkChangesUnreadAtom(computer));
  const [selected, setSelected] = useState<string>();
  /** The quark whose page is open: its marketplace, and where it installs from. */
  const [page, setPage] = useState<{ market: string; url: string; path?: string }>();
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<Pending>();
  // Only refusals with no installer record live here. A recorded install
  // failure is read from the shared snapshot, never copied from its reply.
  const [notice, setNotice] = useState<{
    problem: Problem;
    tile?: { key: string; commit?: string };
  }>();
  const problem = notice?.tile ? undefined : notice?.problem;
  const setProblem = useCallback((problem: Problem | undefined) => {
    setNotice(problem ? { problem } : undefined);
  }, []);
  const [adding, setAdding] = useState(false);
  const [formProblem, setFormProblem] = useState<Problem>();
  const reviews = useReview(quarks);
  const summaryPrefix = useId();
  const alive = useRef(false);
  const busy = useRef(false);
  useEffect(() => {
    alive.current = true;
    // A marketplace that can't be read says so in its own state; this fails
    // only when main can't be asked at all.
    marketplaces.read().catch((cause) => {
      if (alive.current) setProblem(problemOf(cause));
    });
    return () => {
      alive.current = false;
    };
  }, [marketplaces, setProblem]);

  const run = async <T,>(
    waiting: Pending,
    action: () => Promise<T>,
    fail: (problem: Problem | undefined) => void = setProblem,
  ): Promise<T | undefined> => {
    if (busy.current) return;
    busy.current = true;
    setPending(waiting);
    fail(undefined);
    try {
      return await action();
    } catch (cause) {
      if (alive.current) fail(problemOf(cause));
    } finally {
      busy.current = false;
      if (alive.current) setPending(undefined);
    }
  };
  const refuseTile = (tile: { key: string; commit?: string }) => (problem?: Problem) =>
    setNotice(problem ? { problem, tile } : undefined);
  const openReview = async (key: string, source: GitSourceView, commit?: string) => {
    const fail = refuseTile({ key, ...(commit ? { commit } : {}) });
    const result = await run({ kind: "review", key }, () => marketplaces.prepare(source), fail);
    if (!result) return;
    if (result.ok) reviews.show(result.review);
    else if (alive.current) fail(result.problem);
  };
  const accept = async () => {
    const reviewed = reviews.take();
    if (!reviewed) return;
    const source = reviewed.source;
    const fail =
      source.kind === "git"
        ? refuseTile({ key: entryKey(source), commit: source.commit })
        : setProblem;
    const result: QuarkChangeResult | undefined = await run(
      { kind: "install", quark: reviewed.quark.id, title: reviewed.quark.title },
      () => quarks.accept(reviewed.id),
      fail,
    );
    if (result?.ok) return;
    else if (result && !result.failureId && result.problem.code !== "QUARK_INSTALL_CANCELLED")
      fail(result.problem);
  };

  const locked = pending !== undefined || reviews.held !== undefined;
  const words = searchWords(query);
  const navigate = (url?: string) => {
    setSelected(url);
    setPage(undefined);
  };
  const reload = (url: string) =>
    run({ kind: "reload", url }, () => marketplaces.read({ url, again: true }));
  const remove = async (url: string) => {
    const result = await run({ kind: "remove", url }, () => marketplaces.remove(url));
    if (result?.ok) {
      setSelected((current) => (current === url ? undefined : current));
      setPage((current) => (current?.market === url ? undefined : current));
    } else if (result) setProblem(result.problem);
  };

  /** What this row waits on, shown whatever its actions become meanwhile, as
   * when main's push lands before the reply. */
  const waiting = (key: string) =>
    pending?.kind === "review" && pending.key === key ? (
      <span role="status">Preparing…</span>
    ) : null;
  /** Open, or for a quark turned off, Settings, where it is turned on; for
   * one that can't run, why, beside its update when there is one. */
  const openButton = (own: InstalledQuarkSummary) =>
    own.problem ? (
      <p className="marketplace-note">{own.problem}</p>
    ) : (
      <Button size="sm" aria-label={`Open ${own.title}`} onClick={() => onOpen(own.id)}>
        {own.enabled ? "Open" : "Turn on in Settings"}
      </Button>
    );

  const tileFailure = (market: MarketplaceView, entry: MarketplaceQuarkView) => {
    if (!("quark" in entry) || market.read.state !== "read") return undefined;
    const commit = entry.commit ?? market.read.commit;
    const place = listedSource(market, entry);
    const recorded = installed?.failed.find(
      (failure) =>
        failure.quark === entry.quark.id &&
        failure.source.kind === "git" &&
        samePlace(failure.source, place) &&
        (place.list !== undefined
          ? failure.source.list?.url === place.list.url &&
            failure.source.list.ref === place.list.ref
          : place.ref === undefined || failure.source.ref === place.ref) &&
        failure.source.commit === commit,
    );
    if (recorded) return recorded.problem;
    return notice?.tile?.key === entryKey(place) && notice.tile.commit === commit
      ? notice.problem
      : undefined;
  };

  /** A quark's actions: on its own page, Install or Update is the one filled
   * button; in a list, every row's is quiet. */
  const actions = (market: MarketplaceView, entry: MarketplaceQuarkView, onPage = false) => {
    if (unread) return null;
    if (!installed || !snapshot)
      return <ListState tone="loading">Loading installed quarks…</ListState>;
    const action = marketplaceActions(market, entry, installed.installed, platform);
    // A quark made for other systems says which on its tile: nothing to do here.
    if (action.kind === "unavailable" || action.kind === "elsewhere") return null;
    if (action.kind === "problem") return <ProblemNotice problem={PUBLISHER_FIX} />;
    if (action.kind === "conflict")
      return <p className="marketplace-note">You have another copy of this quark installed.</p>;
    if (action.kind === "newer")
      return (
        <div className="marketplace-actions">
          {action.installed && openButton(action.installed)}
          <p className="marketplace-note">
            {action.installed ? "Update needs a newer Matter" : "Needs a newer Matter"}
          </p>
        </div>
      );
    if (!("quark" in entry)) return null;
    const title = entry.quark.title;
    const source = listedSource(market, entry);
    const key = entryKey(source);
    const failed = tileFailure(market, entry);
    const own = "installed" in action ? action.installed : undefined;
    const verb =
      action.kind === "changed" ? "Replace with the original" : own ? "Update" : "Install";
    return (
      <div className="marketplace-actions">
        {waiting(key)}
        {own && (!failed || !own.problem) && openButton(own)}
        {failed && canAskToFix(failed) ? (
          <Button size="sm" onClick={() => onAsk(fixRequest(`${title}: ${failed.message}`))}>
            Ask Matter to fix it
          </Button>
        ) : null}
        {failed?.code !== "QUARK_NEEDS_UPDATE" &&
          (action.kind === "install" || action.kind === "update" || action.kind === "changed") && (
            <Button
              size="sm"
              {...(action.kind === "changed" || !onPage ? {} : { variant: "primary" as const })}
              aria-label={
                action.kind === "changed"
                  ? `Replace ${title} with the original`
                  : `${verb} ${title}`
              }
              disabled={
                locked ||
                installed.building.some((build) => build.quark === entry.quark.id) ||
                installed.waiting?.includes(entry.quark.id)
              }
              onClick={() =>
                void openReview(
                  key,
                  source,
                  entry.commit ?? (market.read.state === "read" ? market.read.commit : undefined),
                )
              }
            >
              {`${verb}…`}
            </Button>
          )}
        {action.kind === "changed" && <p className="marketplace-note">You have your version.</p>}
      </div>
    );
  };

  const readState = (market: MarketplaceView) => {
    // Not read yet is a wait until a read was asked and failed to reach main,
    // which the problem above says; then it waits for nothing.
    if (market.read.state === "unread" && problem) return <span />;
    if (
      (pending?.kind === "reload" && pending.url === market.url) ||
      market.read.state === "unread" ||
      market.read.state === "reading"
    )
      return <ListState tone="loading">{`Reading ${nameOf(market)}…`}</ListState>;
    if (market.read.state === "failed") {
      const { problem } = market.read;
      // The site out of reach, or failing: the head's Reload tries again.
      // A refused listing is no one's here to fix.
      if (
        problem.code === "SITE_UNREACHABLE" ||
        problem.code === "SITE_FAILED" ||
        !canAskToFix(problem)
      )
        return (
          <div className="marketplace-failure">
            <ProblemNotice problem={problem} />
          </div>
        );
      return (
        <div className="marketplace-failure">
          <ProblemNotice problem={problem} />
          {/* Whatever kept it from being read, Matter's agent takes it from here. */}
          {problem.code && GIT_ACCESS.has(problem.code) ? (
            <Button
              onClick={() =>
                onAsk(
                  `Help me set up Git access to the marketplace ${JSON.stringify(market.url)}. Find out what is missing and fix it with me, asking before running commands that need my approval.`,
                )
              }
            >
              Ask Matter to set up access
            </Button>
          ) : (
            <Button
              onClick={() =>
                onAsk(
                  fixRequest(
                    `The marketplace ${nameOf(market)} (${market.url}) can't be read: ${problem.message}`,
                  ),
                )
              }
            >
              Ask Matter to fix it
            </Button>
          )}
        </div>
      );
    }
    return null;
  };
  const marketHead = (market: MarketplaceView) => (
    <>
      <header className="marketplace-shelf-head">
        <MarketMark market={market} />
        <div className="marketplace-shelf-text">
          <h2 className="marketplace-shelf-name">{nameOf(market)}</h2>
          {market.description && <p className="marketplace-shelf-desc">{market.description}</p>}
        </div>
        <span className="marketplace-head-actions">
          <Tooltip label="Reload">
            <Button
              aria-label={`Reload ${nameOf(market)}`}
              icon={<NavIcon name="reload" />}
              disabled={locked || market.read.state === "reading"}
              onClick={() => void reload(market.url)}
            />
          </Tooltip>
          {!market.official && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove ${nameOf(market)}`}
              disabled={locked}
              onClick={() => void remove(market.url)}
            >
              {pending?.kind === "remove" && pending.url === market.url ? (
                <span role="status">Removing…</span>
              ) : (
                "Remove"
              )}
            </Button>
          )}
        </span>
      </header>
      {market.problem && <ProblemNotice problem={MARKETPLACE_FIX} />}
    </>
  );

  const list = (market: MarketplaceView, marketIndex: number) => {
    const waiting = readState(market);
    if (waiting || market.read.state !== "read") return waiting;
    const entries = market.read.quarks;
    const rows = entries.filter((entry) =>
      "quark" in entry
        ? matchesAll(words, entry.quark.title, entry.quark.summary, entry.quark.id, entry.folder)
        : matchesAll(words, entry.folder, entry.url, entry.problem),
    );
    // A broken entry still occupies its place. Only a complete read can say
    // an installed source is gone; a failed or partial read never can.
    const places = entries.map((entry) => listedSource(market, entry));
    const gone =
      installed?.installed.filter(
        ({ source, title, summary }) =>
          source.kind === "git" &&
          (source.url === market.url ||
            (source.list?.url === market.url && source.list.ref === market.ref)) &&
          !places.some((place) => samePlace(place, source)) &&
          matchesAll(words, title, summary),
      ) ?? [];
    if (!rows.length && !gone.length)
      return (
        <p className="marketplace-note">{words.length ? "No quarks match." : "No quarks yet."}</p>
      );
    return (
      <ul className="marketplace-shelf">
        {rows.map((entry, row) => {
          if ("quark" in entry) {
            const failure = tileFailure(market, entry);
            const summaryId =
              !failure && entry.quark.summary
                ? `${summaryPrefix}-${marketIndex}-${row}`
                : undefined;
            return (
              <li
                className="marketplace-tile"
                aria-label={entry.quark.title}
                key={entryKey(listedSource(market, entry))}
              >
                <button
                  type="button"
                  className="marketplace-tile-open"
                  aria-label={`About ${entry.quark.title}`}
                  aria-describedby={summaryId}
                  onClick={() => setPage({ market: market.url, ...listedSource(market, entry) })}
                >
                  <QuarkText quark={entry.quark} problem={failure} summaryId={summaryId} />
                </button>
                {actions(market, entry)}
              </li>
            );
          }
          return (
            <li
              className="marketplace-tile"
              // biome-ignore lint/suspicious/noArrayIndexKey: an entry this Matter can't read may name no place, so its place in the list's order is all that tells it apart
              key={`${row}:${entryKey(listedSource(market, entry))}`}
            >
              <span className="marketplace-tile-open">
                <QuarkText quark={{ title: entry.folder ?? entry.url ?? nameOf(market) }} />
                <ProblemNotice problem={entry.code ? { message: entry.problem } : PUBLISHER_FIX} />
              </span>
            </li>
          );
        })}
        {gone.map((quark) => (
          <li className="marketplace-tile" key={`gone:${quark.id}`}>
            <span className="marketplace-tile-open">
              <QuarkText quark={quark} summary="No longer in this marketplace." />
            </span>
            <div className="marketplace-actions">{openButton(quark)}</div>
          </li>
        ))}
      </ul>
    );
  };
  const pageMarket = page && snapshot?.marketplaces.find((market) => market.url === page.market);
  const pageEntry =
    page && pageMarket?.read.state === "read"
      ? pageMarket.read.quarks.find((entry) => samePlace(listedSource(pageMarket, entry), page))
      : undefined;
  const pageInstalled =
    page &&
    installed?.installed.find(
      (quark) => quark.source.kind === "git" && samePlace(quark.source, page),
    );
  const pageStatus = pageMarket && readState(pageMarket);
  const railButton = (
    key: string,
    mark: ReactNode,
    label: string,
    active: boolean,
    onClick: () => void,
  ) => (
    <button
      key={key}
      type="button"
      className="marketplace-rail-item"
      data-active={active ? "" : undefined}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
    >
      {mark}
      <span className="marketplace-rail-label" title={label}>
        {label}
      </span>
    </button>
  );
  return (
    <SidebarLayout
      width={200}
      sidebar={
        <SidebarPicks>
          {(picked) => (
            <nav className="marketplace-rail" aria-label="Marketplaces">
              {railButton(
                "all",
                <NavIcon name="marketplace" />,
                "All quarks",
                selected === undefined,
                () => {
                  navigate();
                  picked();
                },
              )}
              {snapshot?.marketplaces.map((market) =>
                railButton(
                  market.url,
                  <MarketMark market={market} />,
                  nameOf(market),
                  selected === market.url,
                  () => {
                    navigate(market.url);
                    picked();
                  },
                ),
              )}
              {/* An icon at the rail's foot, as a sidebar's foot has its actions. */}
              <div className="marketplace-rail-foot">
                <Tooltip label="Add marketplace" side="top">
                  <Button
                    icon={<NavIcon name="add" />}
                    disabled={locked || !snapshot}
                    onClick={() => {
                      setFormProblem(undefined);
                      setAdding(true);
                    }}
                  />
                </Tooltip>
              </div>
            </nav>
          )}
        </SidebarPicks>
      }
    >
      <div className="marketplace-content">
        <SearchField
          className="marketplace-search"
          label="Search quarks"
          value={query}
          onValue={(next) => {
            setQuery(next);
            setPage(undefined);
          }}
        />
        {installed?.building.map((build) => (
          <QuarkBuildProgress
            key={build.id}
            building={build}
            onCancel={(id) =>
              void quarks.cancelInstall(id).catch((cause) => setProblem(problemOf(cause)))
            }
          />
        ))}
        {/* Asked, and waiting for a place while others build. */}
        {pending?.kind === "install" &&
          !installed?.building.some((build) => build.quark === pending.quark) && (
            // The press's own wait, as its review closed: said at once.
            <WaitingLine atOnce>{`Installing ${pending.title}…`}</WaitingLine>
          )}
        {problem && (
          <QuarkProblem problem={problem} onAskToFix={() => onAsk(fixRequest(problem.message))} />
        )}
        {marketsUnread && <ProblemNotice problem={marketsUnread} />}
        {unread && <ProblemNotice problem={unread} />}
        {snapshot?.problem && <ProblemNotice problem={snapshot.problem} />}
        {installed?.problem && <ProblemNotice problem={{ message: installed.problem }} />}
        {!snapshot && !marketsUnread && <ListState tone="loading">Loading marketplaces…</ListState>}
        {page ? (
          <div className="marketplace-page">
            <Button variant="link" className="marketplace-back" onClick={() => setPage(undefined)}>
              Back to quarks
            </Button>
            {pageMarket ? (
              <>
                {pageStatus}
                {pageMarket.read.state === "read" &&
                  !pageStatus &&
                  (pageEntry ? (
                    "quark" in pageEntry ? (
                      <>
                        <QuarkHead
                          quark={pageEntry.quark}
                          problem={tileFailure(pageMarket, pageEntry)}
                        >
                          {actions(pageMarket, pageEntry, true)}
                        </QuarkHead>
                        {/* One for a newer kit fetches nothing: its head's line says so. */}
                        {kitStanding(pageEntry.quark) !== "newer" && (
                          <MarketplaceQuarkPage
                            key={JSON.stringify([
                              page.url,
                              page.path,
                              pageEntry.commit ?? pageMarket.read.commit,
                              pageEntry.tree,
                            ])}
                            marketplaces={marketplaces}
                            source={page}
                            entry={pageEntry}
                            openExternal={openExternal}
                          />
                        )}
                      </>
                    ) : (
                      <ProblemNotice problem={PUBLISHER_FIX} />
                    )
                  ) : pageInstalled ? (
                    <QuarkHead quark={pageInstalled} summary="No longer in this marketplace.">
                      <div className="marketplace-actions">{openButton(pageInstalled)}</div>
                    </QuarkHead>
                  ) : (
                    <ListState>No longer in this marketplace.</ListState>
                  ))}
              </>
            ) : (
              snapshot && (
                <ProblemNotice
                  problem={{
                    message: "This marketplace was removed.",
                    guidance: "Choose a marketplace from the side list.",
                  }}
                />
              )
            )}
          </div>
        ) : (
          <>
            {snapshot?.marketplaces
              .filter((market) => selected === undefined || market.url === selected)
              .map((market, marketIndex) => (
                <section
                  className="marketplace-section"
                  key={market.url}
                  aria-label={nameOf(market)}
                >
                  {marketHead(market)}
                  {list(market, marketIndex)}
                </section>
              ))}
            {snapshot &&
              selected !== undefined &&
              !snapshot.marketplaces.some((market) => market.url === selected) && (
                <ProblemNotice
                  problem={{
                    message: "This marketplace was removed.",
                    guidance: "Choose a marketplace from the side list.",
                  }}
                />
              )}
          </>
        )}
      </div>
      {adding && (
        <AddMarketplace
          busy={pending?.kind === "add"}
          problem={formProblem}
          onCancel={() => setAdding(false)}
          onSubmit={async (source) => {
            const result = await run(
              { kind: "add" },
              () => marketplaces.add(source),
              setFormProblem,
            );
            if (result?.ok) {
              setAdding(false);
              navigate(source.url);
            } else if (result) setFormProblem(result.problem);
          }}
        />
      )}
      {reviews.held && (
        <ReviewCard
          held={reviews.held}
          busy={
            pending !== undefined ||
            installed?.building.some((build) => build.quark === reviews.held?.review.quark.id) ===
              true
          }
          openExternal={openExternal}
          onAsk={onAsk}
          onAccept={() => void accept()}
          onCancel={reviews.close}
        />
      )}
    </SidebarLayout>
  );
}

interface Shown {
  title: string;
  summary?: string;
  icon?: string;
  platforms?: QuarkPlatform[];
}

/** The systems a quark runs on, when not every one. */
function QuarkMeta({ quark }: { quark: Shown }) {
  const only = platformsLabel(quark.platforms);
  if (!only) return null;
  return (
    <span className="marketplace-meta">
      <Pill size="xs" variant="ghost">
        {only}
      </Pill>
    </span>
  );
}

/** A marketplace's mark: its creator's icon, or its name's first letter. */
function MarketMark({ market }: { market: MarketplaceView }) {
  return market.icon ? (
    <span className="marketplace-mark">
      <QuarkIcon url={market.icon} />
    </span>
  ) : (
    <span
      className="marketplace-mark"
      data-initial={initialOf(nameOf(market))}
      aria-hidden="true"
    />
  );
}

/** A quark's icon on its tile, or its title's first letter. */
function QuarkGlyph({ quark, large = false }: { quark: Shown; large?: boolean }) {
  const size = large ? "large" : undefined;
  return quark.icon ? (
    <span className="marketplace-glyph" data-size={size}>
      <QuarkIcon url={quark.icon} />
    </span>
  ) : (
    <span
      className="marketplace-glyph"
      data-size={size}
      data-initial={initialOf(quark.title)}
      aria-hidden="true"
    />
  );
}

/** A quark on a tile: its glyph, its title and the start of its description. */
function QuarkText({
  quark,
  summary,
  problem,
  summaryId,
}: {
  quark: Shown;
  summary?: string;
  problem?: Problem;
  /** Links the full description as the tile button's accessible description. */
  summaryId?: string | undefined;
}) {
  const said = summary ?? quark.summary;
  return (
    <>
      <QuarkGlyph quark={quark} />
      <span className="marketplace-tile-title">{quark.title}</span>
      <QuarkMeta quark={quark} />
      {problem ? (
        <span className="marketplace-quark-problem" role="alert">
          {problem.message}
        </span>
      ) : said ? (
        <TileSummary text={said} describedById={summaryId} />
      ) : null}
    </>
  );
}

/** Clamps `text` to the longest whole-word prefix followed by an ellipsis that
 * satisfies `fits`, trimming trailing pause punctuation before the ellipsis.
 * Leaves `text` unchanged when it already fits, or when breaking on a word
 * would leave an unbroken string (such as an address) off the second line. */
export function clampWords(
  text: string,
  fits: (candidate: string) => boolean,
  fitsOneLine?: (candidate: string) => boolean,
): string {
  if (fits(text)) return text;
  const ends: number[] = [];
  for (const match of text.matchAll(/\S+(?=\s)/g)) {
    ends.push(match.index + match[0].length);
  }
  if (ends.length === 0) return text;
  const candidateAt = (index: number) => `${text.slice(0, ends[index]).replace(/[,;:\s]+$/, "")}…`;
  let low = 0;
  let high = ends.length - 1;
  let best = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (fits(candidateAt(mid))) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (best < 0) return text;
  const chosen = candidateAt(best);
  // If the clamped prefix fits on one line, the next token alone exceeds one
  // line (an unbroken string such as an address): let CSS break it onto line 2.
  if (fitsOneLine?.(chosen)) {
    const rest = text.slice(ends[best]).trimStart();
    const nextWord = rest.split(/\s/, 1)[0] ?? "";
    if (nextWord && !fitsOneLine(nextWord)) return text;
  }
  return chosen;
}

/** A tile's two-line description: clamped on a whole word with an ellipsis when
 * prose overflows, falling back to CSS for long unbroken strings. The visual
 * preview is hidden from assistive tech, which reads the full text once. */
function TileSummary({
  text,
  describedById,
}: {
  text: string;
  describedById?: string | undefined;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(text);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth === 0 || el.clientHeight === 0) {
        setShown(text);
        return;
      }
      const node = el.firstChild;
      if (!(node instanceof Text)) return;
      const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 18;
      const probe = (candidate: string) => {
        node.data = candidate;
        return el.scrollHeight <= el.clientHeight + 1;
      };
      const oneLine = (candidate: string) => {
        node.data = candidate;
        return el.scrollHeight <= lineHeight * 1.5;
      };
      const next = clampWords(text, probe, oneLine);
      node.data = shownRef.current;
      setShown(next);
    };
    const remeasure = () => flushSync(measure);
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(remeasure);
    observer?.observe(el);
    let alive = true;
    const fonts = document.fonts;
    void fonts?.ready.then(() => {
      if (alive) remeasure();
    });
    fonts?.addEventListener?.("loadingdone", remeasure);
    return () => {
      alive = false;
      observer?.disconnect();
      fonts?.removeEventListener?.("loadingdone", remeasure);
    };
  }, [text]);
  return (
    <>
      <span ref={ref} className="marketplace-tile-summary" aria-hidden="true">
        {shown}
      </span>
      {describedById ? (
        <span id={describedById} hidden>
          {text}
        </span>
      ) : (
        <span className="matter-sr-only">{text}</span>
      )}
    </>
  );
}

/** The head of a quark's page: its glyph, title and whole description, with
 * what can be done next below. */
function QuarkHead({
  quark,
  summary,
  problem,
  children,
}: {
  quark: Shown;
  summary?: string;
  problem?: Problem;
  children: ReactNode;
}) {
  const said = summary ?? quark.summary;
  return (
    <section className="marketplace-page-head" aria-label={quark.title}>
      <div className="marketplace-page-heading">
        <QuarkGlyph quark={quark} large />
        <div className="marketplace-page-text">
          <h2 className="marketplace-page-title">{quark.title}</h2>
          <QuarkMeta quark={quark} />
          {problem ? (
            <p className="marketplace-quark-problem" role="alert">
              {problem.message}
            </p>
          ) : said ? (
            <p className="marketplace-page-summary">{said}</p>
          ) : null}
        </div>
      </div>
      {children}
    </section>
  );
}

function MarketplaceQuarkPage({
  marketplaces,
  source,
  entry,
  openExternal,
}: {
  marketplaces: DesktopBridge["marketplaces"];
  /** Where the quark installs from: a repository and a folder in it. */
  source: { url: string; path?: string };
  entry: Extract<MarketplaceQuarkView, { quark: QuarkSummary }>;
  openExternal(url: string): void;
}) {
  const [page, setPage] = useState<Loaded<MarketplacePage>>({ state: "loading" });
  const [picture, setPicture] = useState<number>();
  const [actualSize, setActualSize] = useState(false);
  const pictureTitle = useId();
  useEffect(() => {
    let alive = true;
    marketplaces.page(source.url, source.path).then(
      (result) => {
        if (alive)
          setPage(
            result.ok
              ? { state: "ready", value: result.page }
              : { state: "failed", problem: result.problem },
          );
      },
      (cause) => {
        if (alive) setPage({ state: "failed", problem: problemOf(cause) });
      },
    );
    return () => {
      alive = false;
    };
  }, [marketplaces, source.url, source.path]);
  if (page.state === "loading")
    return <ListState tone="loading">{`Loading ${entry.quark.title}…`}</ListState>;
  if (page.state === "failed") return <ProblemNotice problem={page.problem} />;
  return (
    <>
      {page.value.screenshots.length > 0 && (
        <section className="marketplace-screenshots" aria-label={`${entry.quark.title} pictures`}>
          {page.value.screenshots.map((source, index) => (
            <button
              key={source}
              type="button"
              className="marketplace-picture"
              aria-label={`Open ${entry.quark.title} picture ${index + 1}`}
              onClick={() => {
                setActualSize(false);
                setPicture(index);
              }}
            >
              <img src={source} alt={`${entry.quark.title} · ${index + 1}`} />
            </button>
          ))}
        </section>
      )}
      {page.value.readme && (
        <article className="marketplace-readme" aria-label={`About ${entry.quark.title}`}>
          <ConversationMarkdown
            text={page.value.readme}
            onOpenLink={openExternal}
            readme={entry.quark.title}
          />
        </article>
      )}
      {picture !== undefined && (
        <ModalBackdrop label="Close picture" onClose={() => setPicture(undefined)}>
          <ModalPanel
            width="medium"
            aria-labelledby={pictureTitle}
            className="marketplace-picture-dialog"
          >
            <header>
              <h3 id={pictureTitle}>
                {entry.quark.title}, picture {picture + 1}
              </h3>
              <Button size="sm" variant="ghost" onClick={() => setPicture(undefined)}>
                Close
              </Button>
            </header>
            <div
              className="marketplace-picture-full"
              data-actual-size={actualSize ? "" : undefined}
            >
              <img
                src={page.value.screenshots[picture]}
                alt={`${entry.quark.title} · ${picture + 1}`}
              />
            </div>
            <footer>
              <Button size="sm" variant="ghost" onClick={() => setActualSize((value) => !value)}>
                {actualSize ? "Fit" : "Actual size"}
              </Button>
            </footer>
          </ModalPanel>
        </ModalBackdrop>
      )}
    </>
  );
}

function AddMarketplace({
  busy,
  problem,
  onSubmit,
  onCancel,
}: {
  busy: boolean;
  problem?: Problem;
  onSubmit(source: Pick<GitSourceView, "url" | "ref">): void;
  onCancel(): void;
}) {
  const [url, setUrl] = useState("");
  const [ref, setRef] = useState("");
  const titleId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (url.trim() && !busy)
      onSubmit({ url: url.trim(), ...(ref.trim() ? { ref: ref.trim() } : {}) });
  };
  return (
    <ModalBackdrop label="Close Add marketplace" onClose={onCancel} dismissible={!busy}>
      <ModalPanel
        as="form"
        width="medium"
        aria-labelledby={titleId}
        className="matter-confirm-modal"
        onSubmit={submit}
      >
        <h2 id={titleId} className="matter-confirm-title">
          Add marketplace
        </h2>
        <div className="matter-confirm-body marketplace-form">
          <FieldRow label="URL">
            <TextField
              mono
              data-modal-initial-focus=""
              value={url}
              placeholder="https://github.com/someone/quarks"
              disabled={busy}
              onChange={(event) => setUrl(event.target.value)}
            />
          </FieldRow>
          <FieldRow label="Branch or tag">
            <TextField
              mono
              value={ref}
              placeholder="Default branch"
              disabled={busy}
              onChange={(event) => setRef(event.target.value)}
            />
          </FieldRow>
          {problem && <ProblemNotice problem={problem} />}
        </div>
        <div className="matter-confirm-actions">
          <Button onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !url.trim()}>
            {busy ? <span role="status">Adding…</span> : "Add"}
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
