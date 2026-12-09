import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { StatusDot, Tooltip } from "@matter/ui";
import { type CSSProperties, type ReactNode, useContext, useState } from "react";
import { toast } from "sonner";
import { AGENT_STANDS_ON_PERSON } from "../sdk/agent-state.ts";
import type { HelperConversation } from "../sdk/conversations.ts";
import { problemOf } from "../sdk/errors.ts";
import { shortcutAria } from "../sdk/shortcuts.ts";
import { Icon } from "../ui/icons.tsx";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { WorkingDots } from "../ui/waiting.tsx";
import { ArrangementPanes } from "./ArrangementPanes.tsx";
import { checkBesideName, trimDots } from "./AwayWindow.tsx";
import { ConversationActivity, RowComputer } from "./ConversationActivity.tsx";
import { OFFLINE, present } from "./computer-presentation.ts";
import { connectionOf, type FramedQuark, oncePerQuark } from "./connections.ts";
import type { OpensConversation } from "./conversation-activity.ts";
import type { UpdateOffer } from "./MatterUpdates.tsx";
import {
  type headline,
  type matterStatus,
  type QuarkSetup,
  StatusDetails,
  statusColor,
} from "./matter-status.tsx";
import { NavIcon } from "./nav-icon.tsx";
import { OnTheComputer } from "./on-the-computer.tsx";
import {
  addedAtom,
  addsAtom,
  type ComputerRecord,
  onlineAtom,
  pressUpdate,
  recordsAtom,
} from "./shell/computers.ts";
import { framedQuarksAtom } from "./shell/matter-state.ts";
import { activeAtom, unseenAtom } from "./shell/notices.ts";
import { connectionsAtom, deviceAtom } from "./shell/registry.tsx";
import { openSettingsAtom, SHOWN_NOW } from "./shell/settings.ts";
import { useShortcutRegistry } from "./shortcuts/use-shortcuts.tsx";
import { updatesLine } from "./UpdatesCard.tsx";
import { useTrying } from "./use-trying.ts";
import { TitleIcon } from "./WindowFrame.tsx";
import { WINDOW_LAYOUTS, type WindowLayout } from "./window-layout.ts";
import { titleText, type WindowTitle } from "./window-places.ts";

/** Quark tiles to a row, as the arrows move through them: the menu's, and home's. */
const PER_ROW = 3;
const HOME_PER_ROW = 4;

/** An open window as home lists it: its title, and whether it is the one in front. */
export interface HomeWindow {
  readonly id: string;
  readonly title: WindowTitle;
  readonly front: boolean;
  /** The computer it is saved on, whose name its row keeps while that one is away. */
  readonly computer?: string | undefined;
}

/** Home's lines for the computers that aren't well, one each, as every
 * place says it (`present`): where it stands and what to check, with Try
 * now where it is offered; while a try is said (`useTrying`), that it
 * connects. None while all answer. While the device is offline, one line
 * (`OFFLINE`) for every computer it explains, with nothing to try, and their
 * own lines for those it doesn't. */
function AwayComputers({ close }: { close: () => void }) {
  const records = useAtomValue(recordsAtom);
  const adds = useAtomValue(addsAtom);
  const online = useAtomValue(onlineAtom);
  const offline = records.some(
    (record) => present(record, { adds, online, link: adds === "link" }, false).offline,
  );
  // Pre-filter with `"itself"` so slow initial connects still mount `<AwayComputer>`
  // and reveal "Connecting…" once `useTrying` elapses.
  const visible = records.filter((record) => {
    const shown = present(record, { adds, online, link: adds === "link" }, "itself");
    return shown.shows && !shown.offline;
  });
  if (!offline && visible.length === 0) return null;
  return (
    <div className="nucleus-away-card">
      {offline && (
        <div className="nucleus-away nucleus-away-row" role="status">
          <StatusDot
            size="sm"
            style={{ "--matter-status-color": statusColor("warn") } as CSSProperties}
          />
          <div className="nucleus-away-copy">
            <span className="nucleus-away-said">{OFFLINE.said}</span>
            {OFFLINE.check && (
              <>
                {" "}
                <span className="nucleus-away-check">{OFFLINE.check}</span>
              </>
            )}
          </div>
        </div>
      )}
      {visible.map((record) => (
        <AwayComputer key={record.computer.id} record={record} close={close} />
      ))}
    </div>
  );
}

/** One computer's row on home, while it isn't well: whether a try is said
 * is its own (`useTrying`), so each row holds one. */
function AwayComputer({ record, close }: { record: ComputerRecord; close: () => void }) {
  const registry = useContext(RegistryContext);
  const adds = useAtomValue(addsAtom);
  const online = useAtomValue(onlineAtom);
  const roster = useAtomValue(deviceAtom)?.computers;
  const here = useAtomValue(connectionsAtom).here;
  const openSettings = useAtomSet(openSettingsAtom);
  const trying = useTrying(record);
  const { shows, offline, waits, words, tryNow, act } = present(
    record,
    { adds, online, link: adds === "link" },
    trying,
  );
  if (!shows || offline) return null;
  if (waits)
    return (
      <div className="nucleus-away nucleus-away-row" role="status">
        <div className="nucleus-away-copy">
          <span className="nucleus-away-said">
            {trimDots(words.said)}
            <WorkingDots />
          </span>
        </div>
      </div>
    );
  const check = checkBesideName(words.check, record.computer.name);
  const id = record.computer.id;
  return (
    <div className="nucleus-away nucleus-away-row" role="none" data-menu-row="">
      <StatusDot
        size="sm"
        style={{ "--matter-status-color": statusColor("warn") } as CSSProperties}
      />
      <div className="nucleus-away-copy" role="status">
        <span className="nucleus-away-said">{words.said}</span>
        {check && (
          <>
            {" "}
            <span className="nucleus-away-check">{check}</span>
          </>
        )}
      </div>
      {act === "turnOn" && roster?.kind === "link" && (
        <button
          type="button"
          role="menuitem"
          className="nucleus-away-try nucleus-away-try--compact"
          onClick={() =>
            void roster
              .turn(id, true)
              .catch((cause: unknown) => toast.error(problemOf(cause).message))
          }
        >
          Turn on
        </button>
      )}
      {act === "pairAgain" && roster && roster.kind !== "none" && (
        <button
          type="button"
          role="menuitem"
          className="nucleus-away-try nucleus-away-try--compact"
          onClick={() => {
            close();
            if (roster.kind === "pairing")
              void roster.pair().catch((cause: unknown) => toast.error(problemOf(cause).message));
            else
              openSettings({
                target: { page: "connections", pairAgain: id },
                on: here ? { computer: here.computer.id } : SHOWN_NOW,
              });
          }}
        >
          Pair again
        </button>
      )}
      {act === "update" &&
        (record.behind?.older === "here" ? (
          <button
            type="button"
            role="menuitem"
            className="nucleus-away-try nucleus-away-try--compact"
            onClick={() => {
              close();
              openSettings({
                target: { page: "about", setting: "version" },
                on: here ? { computer: here.computer.id } : SHOWN_NOW,
              });
            }}
          >
            Update
          </button>
        ) : (
          roster?.kind === "link" &&
          record.behind?.older === "there" &&
          record.behind.press.kind === "ready" && (
            <button
              type="button"
              role="menuitem"
              className="nucleus-away-try nucleus-away-try--compact"
              onClick={() => {
                const behind = record.behind;
                if (behind?.older !== "there" || behind.press.kind !== "ready") return;
                if (behind.press.working > 0 || !behind.there) {
                  close();
                  openSettings({
                    target: { page: "connections" },
                    on: here ? { computer: here.computer.id } : SHOWN_NOW,
                  });
                  return;
                }
                void pressUpdate(registry, roster, id, behind.there, behind.here).catch(
                  (cause: unknown) => toast.error(problemOf(cause).message),
                );
              }}
            >
              Update
            </button>
          )
        ))}
      {tryNow && (
        <button
          type="button"
          role="menuitem"
          className="nucleus-away-try nucleus-away-try--compact"
          aria-label={`Try ${record.computer.name} now`}
          onClick={tryNow}
        >
          Try now
        </button>
      )}
    </div>
  );
}

/** What the nucleus opens. A status line only while something needs the
 * person or is changing, saying what, with its fix beside it; each quark as a
 * tile, lit while its window is open, dotted while it needs something or has
 * a notification the person hasn't seen; Matter's own update, while the person
 * has something to do about it; the quarks' updates waiting, while any do;
 * then one row: how windows sit (the tiled arrangements and floating), the
 * conversation, Settings, the Marketplace and Search, which opens the
 * palette, as a letter typed in the menu does. */
export function MatterMenu({
  summary,
  heading,
  needs,
  open,
  arrangement,
  onArrangement,
  onQuark,
  tileOn,
  onSetUp,
  onSettings,
  onMarketplace,
  onConversation,
  onActiveConversation,
  onFarAsk,
  conversationName,
  onAddQuarks,
  onWaiting,
  onNotification,
  updates,
  onUpdates,
  matterUpdates,
  close,
  onSearch,
  home,
}: {
  summary: ReturnType<typeof matterStatus>;
  heading: ReturnType<typeof headline>;
  /** The first page each quark still needs set up, by quark ID. */
  needs: Record<string, QuarkSetup>;
  open: (quarkId: string) => boolean;
  arrangement: WindowLayout;
  onArrangement: (value: WindowLayout) => void;
  onQuark: (quarkId: string) => void;
  /** The computer a tile's press lands on (`planOneAtATime`): the window it
   * brings forward's, else the one a window opens on. */
  tileOn?: (quarkId: string) => string | undefined;
  onSetUp: (quarkId: string, tab: string, row?: string) => void;
  onSettings: () => void;
  onMarketplace: () => void;
  /** Opens Matter's conversation, in its own window. */
  onConversation: () => void;
  onActiveConversation: (owner: OpensConversation, computer: string) => void;
  /** A helper another computer started here, waiting on the person: its card. */
  onFarAsk: (helper: HelperConversation, computer: string) => void;
  /** A conversation’s current window title, when one names it. */
  conversationName?: (owner: OpensConversation) => string | undefined;
  onAddQuarks: () => void;
  /** Opens what waits for the person; absent while nothing does. */
  onWaiting?: () => void;
  /** Opens what the newest unseen notification is about; absent while none is unseen. */
  onNotification?: () => void;
  /** How many quarks have an update waiting. */
  updates: number;
  /** Opens their review. */
  onUpdates: () => void;
  /** Matter's own update, each line with what its button does. */
  matterUpdates: readonly UpdateOffer[];
  close: () => void;
  /** Opens the palette. */
  onSearch: () => void;
  /** Home: the menu as the page's root in compact, filling it. Who is away, a
   * row per open window, which puts it in front or closes it, the rest in words, and its
   * search, which asks Matter too, at its foot; how windows sit is no choice
   * there. */
  home?:
    | {
        readonly windows: readonly HomeWindow[];
        onWindow(id: string): void;
        onClose(id: string): void;
        readonly search: ReactNode;
      }
    | undefined;
}) {
  // Each quark once, whatever computers run it: this computer's, else the
  // first computer's that has it, where a tile opens one when it has none.
  const quarks = oncePerQuark(useAtomValue(framedQuarksAtom));
  // With more than one computer, a tile names on hover the computer its press
  // lands on: the window it brings forward's, else where it opens one.
  const held = useAtomValue(connectionsAtom);
  const onComputer = (quark: FramedQuark) =>
    held.all.length > 1
      ? connectionOf(held, tileOn?.(quark.manifest.id) ?? quark.computer)?.computer.name
      : undefined;
  // What works or waits on every computer the page holds, and what each told the person.
  const unseen = useAtomValue(unseenAtom);
  const active = useAtomValue(activeAtom);
  // With several computers a row says its computer after its place; home's, by its icon.
  const conversations = active.map((conversation) => {
    const name =
      held.all.length > 1 && !home
        ? connectionOf(held, conversation.computer)?.computer.name
        : undefined;
    if (!name) return conversation;
    const { title } = conversation;
    return {
      ...conversation,
      title: { ...title, place: title.place ? `${title.place} · ${name}` : name },
    };
  });
  /** What any connected computer's copy of this quark told the person
   * (matching `oncePerQuark` tile deduplication). */
  const notificationOf = (quark: FramedQuark) =>
    unseen.findLast((each) => each.quark.id === quark.manifest.id)?.notification.title;
  const shortcuts = useShortcutRegistry();
  const shortcut = (key: "settings" | "palette") => {
    const label = shortcuts?.label(key);
    const chords = shortcuts?.matterKeys.find((bound) => bound.command.key === key)?.chords;
    if (!label || !chords) return undefined;
    return { label, keys: chords.map((chord) => shortcutAria(chord, shortcuts.mac)).join(" ") };
  };
  const [details, setDetails] = useState(false);
  const { line, tone } = heading;
  const act = (run: () => void) => () => {
    close();
    run();
  };
  /** Why a quark doesn't run, from its line in the status. */
  const problem = (id: string) =>
    summary.items.find((item) => item.quark === id && item.tone === "danger")?.summary;
  const nameOf = (quark: FramedQuark) => quark.manifest.title;
  // A quark with no window needs setup too, though it has no tile.
  const [needing] = Object.entries(needs);
  /** The status line leads with quarks that need an update, which every
   * update waiting reviews: then it is the menu's one line of updates. */
  const updatesLead =
    !onWaiting && !onNotification && summary.issues > 0 && summary.needUpdate > 0 && updates > 0;
  /** The status line says Matter's worst, and its button fixes it: nothing
   * waits for an answer or is to open, and no update leads. */
  const worstLeads = !onWaiting && !onNotification && !updatesLead && summary.issues > 0;
  /** What the status line's own button does about it. */
  const fix: { text: string; label: string; run: () => void } | undefined = onWaiting
    ? { text: "Answer", label: "Answer what waits for you", run: onWaiting }
    : onNotification
      ? { text: "Open", label: "Open what it's about", run: onNotification }
      : updatesLead
        ? { text: "Review", label: `Review ${updatesLine(updates)}`, run: onUpdates }
        : worstLeads
          ? summary.worst?.action && {
              text: summary.worst.action.label,
              label: summary.worst.action.label,
              run: summary.worst.action.run,
            }
          : needing
            ? (() => {
                const [id, need] = needing;
                return {
                  text: "Set up",
                  label: `Set up ${need.name}`,
                  run: () => onSetUp(id, need.tab, need.row),
                };
              })()
            : undefined;
  /** A conversation that waits for the person has its own row under "Needs
   * you", which opens it: the status line doesn't say it a second time. */
  const waitingListed =
    onWaiting !== undefined && conversations.some((each) => AGENT_STANDS_ON_PERSON.has(each.state));
  const status =
    !waitingListed &&
    (heading.attention || summary.tone === "active" || onWaiting !== undefined || !!onNotification);
  // A window's computer at its row's end: where its title names one, and
  // while its computer is away, as the roster has it.
  const roster = useAtomValue(addedAtom);
  const awayOrNamed = (window: HomeWindow) =>
    window.title.computer ??
    (window.computer && !connectionOf(held, window.computer)
      ? roster.find((each) => each.id === window.computer)
      : undefined);
  /** Whether home lists one of Matter's own windows as open. */
  const homeOpen = (id: string) => home?.windows.some((window) => window.id === id) ?? false;
  const footOffered = !homeOpen("settings") || !homeOpen("marketplace");
  const rows: FramedQuark[][] = [];
  const across = home ? HOME_PER_ROW : PER_ROW;
  for (let at = 0; at < quarks.length; at += across) rows.push(quarks.slice(at, at + across));
  /** Home's rows scroll between the mark's row and its dock; the desktop's menu scrolls whole. */
  const listed = (rows: ReactNode) =>
    home ? (
      <div className="nucleus-home-rows" role="none">
        {rows}
      </div>
    ) : (
      rows
    );
  const menu = (
    <div className="nucleus-menu" role="menu" aria-label="Matter" data-home={home ? "" : undefined}>
      {listed(
        <>
          {status && (
            <div className="nucleus-status-row" role="none" data-menu-row="">
              <button
                type="button"
                role="menuitem"
                className="nucleus-status"
                aria-label={`Matter status: ${line}`}
                aria-expanded={details}
                onClick={() => setDetails((value) => !value)}
              >
                <StatusDot
                  size="sm"
                  glow={tone !== "ok"}
                  pulse={tone === "active"}
                  style={{ "--matter-status-color": statusColor(tone) } as CSSProperties}
                />
                <span className="nucleus-status-line">{line}</span>
              </button>
              {fix && (
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-setup"
                  aria-label={fix.label}
                  onClick={act(fix.run)}
                >
                  {fix.text}
                </button>
              )}
            </div>
          )}
          {details && <StatusDetails items={summary.items} act={act} />}
          {conversations.length > 0 && (
            <ConversationActivity
              conversations={conversations.map((conversation) => ({
                ...conversation,
                name:
                  (conversation.owner.kind !== "helper" &&
                    conversationName?.(conversation.owner)) ||
                  conversation.name,
              }))}
              computerOf={
                home &&
                ((id) => (held.all.length > 1 ? connectionOf(held, id)?.computer : undefined))
              }
              onOpen={(owner, computer) => act(() => onActiveConversation(owner, computer))()}
              onFarAsk={(helper, computer) => act(() => onFarAsk(helper, computer))()}
            />
          )}
          {/* Each computer that isn't well; on home under its cards, over the quarks. */}
          {!home && <AwayComputers close={close} />}
          {home && home.windows.length > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: a menu groups its items with ARIA groups
            <div className="nucleus-windows" role="group" aria-label="Open">
              <span className="nucleus-card-name" aria-hidden="true">
                Open
              </span>
              <div className="nucleus-card" role="none">
                {home.windows.map((window) => (
                  <div
                    key={window.id}
                    className="nucleus-window-row"
                    role="none"
                    data-menu-row=""
                    data-front={window.front || undefined}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="nucleus-window"
                      aria-current={window.front || undefined}
                      aria-label={titleText(window.title)}
                      onClick={act(() => home.onWindow(window.id))}
                    >
                      {window.title.icon && <TitleIcon icon={window.title.icon} />}
                      <span className="nucleus-window-words">
                        <span className="nucleus-window-quark">{window.title.quark}</span>
                        {window.title.place && (
                          <span className="nucleus-window-place">{window.title.place}</span>
                        )}
                      </span>
                      <RowComputer of={awayOrNamed(window)} />
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="nucleus-window-close"
                      aria-label={`Close ${titleText(window.title)}`}
                      onClick={(event) => {
                        const row = event.currentTarget.parentElement;
                        const beside = row?.nextElementSibling ?? row?.previousElementSibling;
                        beside?.querySelector<HTMLElement>(".nucleus-window-close")?.focus();
                        home.onClose(window.id);
                      }}
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {home && <AwayComputers close={close} />}
          {/* Quarks made from a folder that need changes, on a line of their own
          whenever the status line says something else. */}
          {summary.changes &&
            !(worstLeads && summary.changes === summary.worst) &&
            summary.changes.action && (
              <div className="nucleus-status-row nucleus-updates" role="none" data-menu-row="">
                <span className="nucleus-status-line">{summary.changes.problem}</span>
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-setup"
                  aria-label={`${summary.changes.action.label}: ${summary.changes.problem}`}
                  onClick={act(summary.changes.action.run)}
                >
                  {summary.changes.action.label}
                </button>
              </div>
            )}
          {quarks.length === 0 ? (
            <button
              type="button"
              role="menuitem"
              className="nucleus-item"
              onClick={act(onAddQuarks)}
            >
              <NavIcon name="quarks" />
              Ask Matter to make a quark
            </button>
          ) : (
            <div className="nucleus-tiles" role="none">
              {rows.map((row) => (
                <div
                  key={row[0]?.manifest.id}
                  className="nucleus-tile-row"
                  role="none"
                  data-menu-row=""
                >
                  {row.map((quark) => {
                    const id = quark.manifest.id;
                    const need = needs[id];
                    const failed = problem(id);
                    const name = nameOf(quark);
                    const notified = notificationOf(quark);
                    const said = failed ?? need?.label ?? notified;
                    // Said as Matter's own tooltips are, its computer only while there are several.
                    const told = [
                      said ? `${name}: ${said}` : name,
                      onComputer(quark) && `on ${onComputer(quark)}`,
                    ]
                      .filter(Boolean)
                      .join(", ");
                    return (
                      <Tooltip key={id} label={told}>
                        <button
                          type="button"
                          role="menuitem"
                          className="nucleus-tile"
                          aria-label={[name, said ?? (open(id) ? "open" : undefined)]
                            .filter(Boolean)
                            .join(", ")}
                          data-open={open(id) || undefined}
                          data-tone={failed ? "danger" : need || notified ? "warn" : undefined}
                          onClick={act(() => onQuark(id))}
                        >
                          {quark.iconUrl ? (
                            <QuarkIcon url={quark.iconUrl} />
                          ) : (
                            <NavIcon name="quarks" />
                          )}
                          <span className="nucleus-tile-name">{name}</span>
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
          {matterUpdates.map((offer) => (
            <div
              key={offer.line}
              className="nucleus-status-row nucleus-updates"
              role="none"
              data-menu-row=""
            >
              <span className="nucleus-status-line" role="status">
                {offer.line}
              </span>
              {offer.label && offer.run && (
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-setup"
                  aria-label={`${offer.label}: ${offer.line}`}
                  onClick={act(offer.run)}
                >
                  {offer.label}
                </button>
              )}
              {offer.onTheComputer && <OnTheComputer act="Update" />}
            </div>
          ))}
          {updates > 0 && !updatesLead && (
            <div className="nucleus-status-row nucleus-updates" role="none" data-menu-row="">
              <span className="nucleus-status-line">{updatesLine(updates)}</span>
              <button
                type="button"
                role="menuitem"
                className="nucleus-setup"
                aria-label={`Review ${updatesLine(updates)}`}
                onClick={act(onUpdates)}
              >
                Review
              </button>
            </div>
          )}
          {(!home || footOffered) && <hr className="nucleus-rule" />}
          {home ? (
            // Matter's own windows, while they aren't open: an open one is its row above.
            <>
              {!homeOpen("settings") && (
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-item"
                  onClick={act(onSettings)}
                >
                  <NavIcon name="settings" />
                  Settings
                </button>
              )}
              {!homeOpen("marketplace") && (
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-item"
                  onClick={act(onMarketplace)}
                >
                  <NavIcon name="marketplace" />
                  Marketplace
                </button>
              )}
            </>
          ) : (
            <div className="nucleus-foot" role="none" data-menu-row="">
              {WINDOW_LAYOUTS.map((option) => (
                <Tooltip key={option.value} label={option.label}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={option.value === arrangement}
                    aria-label={option.label}
                    className="nucleus-arrangement-choice"
                    onClick={() => onArrangement(option.value)}
                  >
                    <ArrangementPanes arrangement={option.value} />
                  </button>
                </Tooltip>
              ))}
              <Tooltip label="Ask Matter">
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-tool"
                  aria-label="Ask Matter"
                  onClick={act(onConversation)}
                >
                  <NavIcon name="conversation" />
                </button>
              </Tooltip>
              <Tooltip label="Settings" shortcut={shortcut("settings")}>
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-tool"
                  aria-label="Settings"
                  onClick={act(onSettings)}
                >
                  <NavIcon name="settings" />
                </button>
              </Tooltip>
              <Tooltip label="Marketplace">
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-tool"
                  aria-label="Marketplace"
                  onClick={act(onMarketplace)}
                >
                  <NavIcon name="marketplace" />
                </button>
              </Tooltip>
              <Tooltip label="Search" shortcut={shortcut("palette")}>
                <button
                  type="button"
                  role="menuitem"
                  className="nucleus-tool"
                  aria-label="Search"
                  onClick={act(onSearch)}
                >
                  <NavIcon name="search" />
                </button>
              </Tooltip>
            </div>
          )}
        </>,
      )}
    </div>
  );
  if (!home) return menu;
  return (
    <>
      {menu}
      {/* A menu holds no field: home's search is beside it, at its foot. */}
      <div className="matter-dock-foot nucleus-home-dock" data-menu-row="">
        {home.search}
      </div>
    </>
  );
}
