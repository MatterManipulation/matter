import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button, ListState, ProblemNotice, StatusDot, Tooltip } from "@matter/ui";
import { ComputerGlyph } from "@matter/ui/host";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type CSSProperties, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Standing } from "../contract/computers.ts";
import { type Problem, problemLine, problemOf } from "../sdk/errors.ts";
import { Icon } from "../ui/icons.tsx";
import { useShownWait } from "../ui/shown-wait.ts";
import { WaitingLine, WorkingDots } from "../ui/waiting.tsx";
import { type Presented, present } from "./computer-presentation.ts";
import { statusColor } from "./matter-status.tsx";
import {
  addsAtom,
  type ComputerRecord,
  computersAtom,
  onlineAtom,
  pressUpdate,
  recordsAtom,
} from "./shell/computers.ts";
import { refusal } from "./shell/main.ts";
import { connectionsAtom, deviceAtom } from "./shell/registry.tsx";
import { openSettingsAtom, SHOWN_NOW } from "./shell/settings.ts";
import type { SpansLine } from "./spans-line.ts";
import { useTrying } from "./use-trying.ts";

const WAS_UNREACHABLE_PREFIX = "matter.was-unreachable:";
/** Per-session cache hydrated once per computer ID from `sessionStorage` so
 * React StrictMode double-invocations and multiple mounted windows (`WindowPill`
 * + `AwayWindow`) all observe the same reload flag without consuming it away. */
const wasUnreachableSession = new Map<string, boolean>();

function readWasUnreachable(id: string | undefined): boolean {
  if (!id) return false;
  if (typeof sessionStorage !== "undefined") {
    try {
      const key = `${WAS_UNREACHABLE_PREFIX}${id}`;
      if (sessionStorage.getItem(key) === "1") {
        sessionStorage.removeItem(key);
        wasUnreachableSession.set(id, true);
        return true;
      }
    } catch {
      // Storage unavailable in restricted environments.
    }
  }
  return wasUnreachableSession.get(id) === true;
}

function clearWasUnreachable(id: string) {
  wasUnreachableSession.delete(id);
}

function writeWasUnreachable(id: string, unreachable: boolean) {
  if (typeof sessionStorage === "undefined") return;
  try {
    const key = `${WAS_UNREACHABLE_PREFIX}${id}`;
    if (unreachable) sessionStorage.setItem(key, "1");
    else sessionStorage.removeItem(key);
  } catch {
    // Storage unavailable in restricted environments.
  }
}

/** Avoids repeating `name` in the advice line when the line or header beside it already names it. */
export function checkBesideName(check: string | undefined, name: string): string | undefined {
  if (!check) return undefined;
  if (check === `Check Matter on ${name} and Tailscale on both.`) {
    return "Check Matter there and Tailscale on both.";
  }
  return check;
}

/** Computer `id` as every place says it (`present`), whether a try is said
 * by the timing rule (`useTrying`); none before the device's roster lists it. */
export function usePresented(
  id: string | undefined,
): { name: string; shown: Presented } | undefined {
  const record = useAtomValue(recordsAtom).find((each) => each.computer.id === id);
  const adds = useAtomValue(addsAtom);
  const online = useAtomValue(onlineAtom);
  const trying = useTrying(record);
  return (
    record && {
      name: record.computer.name,
      shown: present(record, { adds, online, link: adds === "link" }, trying),
    }
  );
}

/** Steady presentation for window chrome and cold away cards: once a computer is
 * known unreachable (including across a reload in the same session), neither
 * background retries nor a manual Try now flash back to "Connecting"; instead
 * `tryingNow` keeps Try now mounted and busy in place. */
function useSteadyPresented(id: string | undefined): {
  record: ComputerRecord | undefined;
  name: string | undefined;
  shown: Presented | undefined;
  tryingNow: boolean;
} {
  const record = useAtomValue(recordsAtom).find((each) => each.computer.id === id);
  const adds = useAtomValue(addsAtom);
  const online = useAtomValue(onlineAtom);
  const trying = useTrying(record);
  const [wasUnreachableAtReload, setWasUnreachableAtReload] = useState(() =>
    readWasUnreachable(id),
  );
  const lastIdRef = useRef(id);
  if (lastIdRef.current !== id) {
    lastIdRef.current = id;
    setWasUnreachableAtReload(readWasUnreachable(id));
  }
  const unreachableNowRef = useRef(false);
  unreachableNowRef.current =
    record?.reach?.kind === "unreachable" ||
    (wasUnreachableAtReload && (record?.reach === undefined || record.reach.kind === "connecting"));

  useEffect(() => {
    if (!id || typeof window === "undefined") return;
    const persist = () => writeWasUnreachable(id, unreachableNowRef.current);
    window.addEventListener("beforeunload", persist);
    window.addEventListener("pagehide", persist);
    return () => {
      window.removeEventListener("beforeunload", persist);
      window.removeEventListener("pagehide", persist);
    };
  }, [id]);

  useEffect(() => {
    if (id && record?.reach && record.reach.kind !== "connecting") {
      clearWasUnreachable(id);
      setWasUnreachableAtReload(false);
    }
  }, [id, record?.reach]);

  if (!record) return { record: undefined, name: undefined, shown: undefined, tryingNow: false };

  const rememberedUnreachable =
    record.connection === undefined &&
    (record.reach === undefined || record.reach.kind === "connecting") &&
    wasUnreachableAtReload;
  const effective: ComputerRecord = rememberedUnreachable
    ? { ...record, reach: { kind: "unreachable" } }
    : record;
  const settled = effective.reach !== undefined && effective.reach.kind !== "connecting";
  const shown = present(
    effective,
    { adds, online, link: adds === "link" },
    settled ? false : trying,
  );
  const tryingNow = settled && trying === "asked";
  return { record: effective, name: record.computer.name, shown, tryingNow };
}

/** Strips trailing ellipsis or period so animated dots never double up. */
export const trimDots = (text: string) => text.replace(/(?:\.\.\.|\u2026|\.)$/u, "");

/** How long a window's computer is away before its chrome badge says so:
 * a drop shorter than two seconds shows nothing. */
const AWAY_LINE_MS = 2000;

/** Matches `--matter-motion-leave` in `tokens.css` so the badge fades out
 * smoothly when the computer comes back, with zero layout shift. */
const AWAY_LEAVE_MS = 120;

const reducedMotion = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Concise status words when the header or pill already names the computer;
 * full words naming the computer when the header does not. */
export function awayLabel(
  status: Pick<AwayStatus, "name" | "said" | "waits" | "standing" | "offline" | "tryingNow">,
  namesComputer: boolean,
): string {
  // A try the person asked for says so while it runs, in the words it is
  // announced with: "Not reachable" beside a busy Try now reads as its answer.
  if (status.tryingNow) return namesComputer ? "Reconnecting" : `Reconnecting to ${status.name}`;
  if (!namesComputer) return trimDots(status.said);
  if (status.offline) return "Offline";
  switch (status.standing) {
    case "connecting":
      return "Connecting";
    case "reconnecting":
      return "Reconnecting";
    case "updating":
      return "Updating";
    case "unpaired":
    case "another":
      return "Pair again";
    case "off":
      return "Off here";
    case "outdated":
      return status.waits ? "Updating" : "Update needed";
    default:
      return status.waits ? "Reconnecting" : "Not reachable";
  }
}

export interface AwayStatus {
  readonly name: string;
  readonly said: string;
  readonly check: string | undefined;
  readonly waits: boolean;
  readonly standing: Standing["kind"];
  readonly offline: boolean;
  readonly tryNow: (() => void) | undefined;
  /** True while a person-requested Try now is in flight; keeps Try now mounted and busy. */
  readonly tryingNow: boolean;
  /** Increments each time a person-requested try ends without connecting. */
  readonly tryFailedCount: number;
  readonly liveAway: boolean;
}

export interface AwayDisplay {
  /** Present while the status is active or fading out after reconnect. */
  readonly status: AwayStatus | null;
  /** True during the brief opacity fade-out after the computer returns. */
  readonly leaving: boolean;
  /** Active (non-leaving) status, used by the live region and actions. */
  readonly active: AwayStatus | null;
}

/**
 * Delayed connection status for a window's computer: respects the 2 s grace
 * period and minimum 400 ms hold (`useShownWait`) for a dropped live
 * connection, shows immediately for a cold-opened kept window, and fades out
 * over `AWAY_LEAVE_MS` (instant under reduced motion) when returning.
 */
export function useAwayStatus(computer: string | undefined): AwayDisplay {
  const { record, name, shown: presented, tryingNow } = useSteadyPresented(computer);
  const conn = record?.connection;
  const liveAway = conn?.state.kind === "away";
  const coldAway =
    record !== undefined &&
    conn === undefined &&
    (presented?.shows === true || presented?.waits === true);

  const rawSaid = liveAway && presented ? presented.words.said : null;
  const rawCheck = liveAway && presented ? presented.words.check : undefined;
  const waits = presented?.waits === true;
  const standingKind: Standing["kind"] = presented?.standing.kind ?? "unreachable";
  const offline = presented?.offline === true;
  const shown = useMemo(
    () =>
      rawSaid === null
        ? null
        : { said: rawSaid, check: rawCheck, waits, standing: standingKind, offline },
    [rawSaid, rawCheck, waits, standingKind, offline],
  );
  const held = useShownWait(shown, AWAY_LINE_MS);

  const [tryFailedCount, setTryFailedCount] = useState(0);
  const wasTryingRef = useRef(false);
  const stillAway = held !== null || coldAway;
  useEffect(() => {
    const wasTrying = wasTryingRef.current;
    wasTryingRef.current = tryingNow;
    if (wasTrying && !tryingNow && stillAway) {
      setTryFailedCount((count) => count + 1);
    }
    if (!stillAway) {
      setTryFailedCount(0);
    }
  }, [tryingNow, stillAway]);

  const active: AwayStatus | null =
    !presented || name === undefined
      ? null
      : held !== null
        ? {
            name,
            said: held.said,
            check: held.check,
            waits: held.waits,
            standing: held.standing,
            offline: held.offline,
            tryNow: liveAway ? presented.tryNow : undefined,
            tryingNow: liveAway && tryingNow,
            tryFailedCount,
            liveAway,
          }
        : coldAway
          ? {
              name,
              said: presented.words.said,
              check: presented.words.check,
              waits: presented.waits === true,
              standing: presented.standing.kind,
              offline: presented.offline,
              tryNow: presented.tryNow,
              tryingNow,
              tryFailedCount,
              liveAway: false,
            }
          : null;

  const [leavingStatus, setLeavingStatus] = useState<AwayStatus | null>(null);
  const prevActive = useRef<AwayStatus | null>(null);

  useEffect(() => {
    const before = prevActive.current;
    prevActive.current = active;
    if (active !== null) {
      setLeavingStatus(null);
      return;
    }
    if (before === null || reducedMotion()) {
      setLeavingStatus(null);
      return;
    }
    setLeavingStatus(before);
    const timer = setTimeout(() => setLeavingStatus(null), AWAY_LEAVE_MS);
    return () => clearTimeout(timer);
  }, [active]);

  if (active !== null) return { status: active, leaving: false, active };
  if (leavingStatus !== null) return { status: leavingStatus, leaving: true, active: null };
  return { status: null, leaving: false, active: null };
}

/**
 * Polite live region that stays mounted for a window so assistive tech hears
 * connection status once when it appears/escalates, when a manual try starts
 * or fails, and once when it clears, without ever moving focus.
 */
export function AwayLiveRegion({
  active,
  spans,
}: {
  active: AwayStatus | null;
  spans?: SpansLine | null | undefined;
}) {
  const [announcement, setAnnouncement] = useState("");
  const last = useRef<{ kind: "none" | "away" | "spans"; name?: string; key: string }>({
    kind: "none",
    key: "",
  });

  useEffect(() => {
    if (active) {
      if (active.tryingNow) {
        const nextKey = `trying:${active.name}:${active.tryFailedCount}`;
        if (last.current.key !== nextKey) {
          last.current = { kind: "away", name: active.name, key: nextKey };
          setAnnouncement(`Reconnecting to ${active.name}…`);
        }
        return;
      }
      if (active.tryFailedCount > 0) {
        const nextKey = `failed:${active.name}:${active.tryFailedCount}`;
        if (last.current.key !== nextKey) {
          last.current = { kind: "away", name: active.name, key: nextKey };
          setAnnouncement(`${active.name} still isn't reachable.`);
        }
        return;
      }
      const nextKey = `away:${active.name}:${active.said}`;
      if (last.current.key !== nextKey) {
        last.current = { kind: "away", name: active.name, key: nextKey };
        setAnnouncement(active.said);
      }
      return;
    }
    if (spans) {
      const nextKey = `spans:${spans.words}`;
      if (last.current.key !== nextKey) {
        last.current = { kind: "spans", key: nextKey };
        setAnnouncement(spans.words);
      }
      return;
    }
    if (last.current.kind === "away") {
      const backName = last.current.name;
      last.current = { kind: "none", key: "" };
      setAnnouncement(backName ? `${backName} is back.` : "Connected.");
    } else if (last.current.kind === "spans") {
      last.current = { kind: "none", key: "" };
      setAnnouncement("All computers are back.");
    }
  }, [active, spans]);

  return (
    <span className="matter-sr-only" aria-live="polite" aria-atomic="true">
      {announcement}
    </span>
  );
}

/** Centered empty state for a cold-opened window whose computer isn't connected. */
export function AwayWindow({ computer }: { computer: string | undefined }) {
  const registry = useContext(RegistryContext);
  const said = useAtomValue(computersAtom);
  const roster = useAtomValue(deviceAtom)?.computers;
  const here = useAtomValue(connectionsAtom).here;
  const [problem, setProblem] = useState<Problem>();
  const openSettings = useAtomSet(openSettingsAtom);
  const { record, name, shown, tryingNow } = useSteadyPresented(computer);
  const unread = AsyncResult.isSuccess(said) && !said.value.ok ? said.value.problem : refusal(said);
  if (unread) return <ListState>{problemLine(unread)}</ListState>;
  if (!shown || name === undefined || computer === undefined)
    return AsyncResult.isSuccess(said) ? null : STARTING;
  const { words } = shown;
  if (shown.waits && !words.check) return <WaitingLine atOnce>{words.said}</WaitingLine>;
  const advice = checkBesideName(words.check, name);
  return (
    <div className="away-empty-center" role="status">
      <div className="away-empty-card">
        <div className="away-empty-icon" aria-hidden="true">
          <ComputerGlyph icon={record?.computer.icon ?? "laptop"} />
          <span
            className="away-empty-dot"
            style={{ "--matter-status-color": statusColor("warn") } as CSSProperties}
          />
        </div>
        <h2 className="away-empty-title">{words.said}</h2>
        {advice && <p className="away-empty-check">{advice}</p>}
        <div className="away-empty-actions">
          {shown.act === "turnOn" && roster?.kind === "link" && (
            <Button
              size="sm"
              onClick={() => {
                setProblem(undefined);
                roster.turn(computer, true).catch((cause: unknown) => setProblem(problemOf(cause)));
              }}
            >
              Turn on
            </Button>
          )}
          {shown.act === "pairAgain" && roster && roster.kind !== "none" && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setProblem(undefined);
                if (roster.kind === "pairing")
                  roster.pair().catch((cause: unknown) => setProblem(problemOf(cause)));
                else
                  openSettings({
                    target: { page: "connections", pairAgain: computer },
                    on: here ? { computer: here.computer.id } : SHOWN_NOW,
                  });
              }}
            >
              Pair again
            </Button>
          )}
          {shown.act === "update" &&
            (record?.behind?.older === "here" ? (
              <Button
                size="sm"
                onClick={() =>
                  openSettings({
                    target: { page: "about", setting: "version" },
                    on: here ? { computer: here.computer.id } : SHOWN_NOW,
                  })
                }
              >
                Update this computer
              </Button>
            ) : (
              roster?.kind === "link" &&
              record?.behind?.older === "there" &&
              record.behind.press.kind === "ready" && (
                <Button
                  size="sm"
                  onClick={() => {
                    const behind = record.behind;
                    if (behind?.older !== "there" || behind.press.kind !== "ready") return;
                    if (behind.press.working > 0 || !behind.there) {
                      openSettings({
                        target: { page: "connections" },
                        on: here ? { computer: here.computer.id } : SHOWN_NOW,
                      });
                      return;
                    }
                    setProblem(undefined);
                    pressUpdate(registry, roster, computer, behind.there, behind.here).catch(
                      (cause: unknown) => setProblem(problemOf(cause)),
                    );
                  }}
                >
                  Update
                </Button>
              )
            ))}
          {shown.tryNow && (
            <Button
              size="sm"
              className="away-empty-try"
              aria-busy={tryingNow || undefined}
              aria-disabled={tryingNow || undefined}
              onClick={() => {
                if (!tryingNow) shown.tryNow?.();
              }}
            >
              <span className="away-try-label" aria-hidden={tryingNow || undefined}>
                Try now
              </span>
              {tryingNow && (
                <span className="away-try-dots">
                  <WorkingDots />
                </span>
              )}
            </Button>
          )}
        </div>
        {problem && <ProblemNotice problem={problem} />}
      </div>
    </div>
  );
}

/** What a window says in its view's place while its computer is away and that
 * place reads what never was read there. */
export function AwayPlace({ name, back }: { name: string; back: (() => void) | undefined }) {
  return (
    <ListState>
      {`Opens when ${name} is back.`}
      {back && (
        <Button size="sm" className="away-window-action" onClick={back}>
          Back
        </Button>
      )}
    </ListState>
  );
}

export function NoComputerWindow() {
  const said = useAtomValue(computersAtom);
  const roster = useAtomValue(deviceAtom)?.computers;
  const here = useAtomValue(connectionsAtom).here;
  const openSettings = useAtomSet(openSettingsAtom);
  const [problem, setProblem] = useState<Problem>();
  if (!AsyncResult.isSuccess(said))
    return refusal(said) ? <AwayWindow computer={undefined} /> : STARTING;
  if (!said.value.ok) return <AwayWindow computer={undefined} />;
  const [first] = said.value.computers;
  return first ? (
    <AwayWindow computer={first.id} />
  ) : (
    <ListState>
      No computer is connected.
      {roster && roster.kind !== "none" && (
        <Button
          size="sm"
          className="away-window-action"
          onClick={() => {
            setProblem(undefined);
            if (roster.kind === "pairing")
              roster.pair().catch((cause: unknown) => setProblem(problemOf(cause)));
            else
              openSettings({
                target: { page: "connections" },
                on: here ? { computer: here.computer.id } : SHOWN_NOW,
              });
          }}
        >
          {roster.kind === "pairing" ? "Pair a computer" : "Add a computer"}
        </Button>
      )}
      {problem && <ProblemNotice problem={problem} />}
    </ListState>
  );
}

const STARTING = <WaitingLine atOnce>Starting Matter…</WaitingLine>;

/**
 * In-chrome status badge that lives directly inside desktop window headers,
 * Settings headings, and far subagent headers — zero extra bars, zero shift.
 */
export function AwayHeaderBadge({
  computer,
  namesComputer = true,
  spans,
  spansTitle,
  onOpenComputer,
}: {
  computer: string | undefined;
  /** Whether the surrounding header already names `computer` (shortens copy). */
  namesComputer?: boolean;
  spans?: SpansLine | null | undefined;
  /** The quark's title, for the accessible name of `Open` when a peer runs another version. */
  spansTitle?: string | undefined;
  onOpenComputer?: ((computer: string) => void) | undefined;
}) {
  const { status, leaving, active } = useAwayStatus(computer);
  const [open, setOpen] = useState(false);
  const slotRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!active || active.waits) setOpen(false);
  }, [active]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !slotRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const live = <AwayLiveRegion active={active} spans={spans} />;

  if (status) {
    const label = awayLabel(status, namesComputer);
    if (status.waits) {
      return (
        <>
          {live}
          <div
            className="away-chrome-slot"
            data-away-status=""
            data-state={status.standing === "connecting" ? "connecting" : "reconnecting"}
            data-leaving={leaving ? "" : undefined}
            aria-hidden={leaving || undefined}
          >
            <Tooltip label={status.said}>
              <span className="away-chrome-badge away-chrome-badge--wait">
                <span className="away-chrome-label">{label}</span>
                <WorkingDots />
              </span>
            </Tooltip>
          </div>
        </>
      );
    }
    const advice = checkBesideName(status.check, status.name);
    // The words a Try now changes them to, or back from: the label holds the
    // wider of the two, so the press moves nothing.
    const holds = awayLabel({ ...status, tryingNow: !status.tryingNow }, namesComputer);
    return (
      <>
        {live}
        <div
          ref={slotRef}
          className="away-chrome-slot"
          data-away-status=""
          data-state="unreachable"
          data-trying={status.tryingNow ? "" : undefined}
          data-leaving={leaving ? "" : undefined}
          aria-hidden={leaving || undefined}
        >
          <div className="away-chrome-group">
            {advice || status.tryNow ? (
              <Tooltip label={advice ? `${status.said} ${advice}` : status.said}>
                <button
                  ref={triggerRef}
                  type="button"
                  className="away-chrome-badge away-chrome-badge--warn"
                  aria-label={advice ? `${status.said} What to check` : status.said}
                  aria-expanded={open}
                  onClick={() => setOpen((was) => !was)}
                >
                  <StatusDot
                    size="sm"
                    style={{ "--matter-status-color": statusColor("warn") } as CSSProperties}
                  />
                  <span className="away-chrome-label" data-holds={holds}>
                    {label}
                  </span>
                  {advice && <Icon name="help" className="away-chrome-help" />}
                </button>
              </Tooltip>
            ) : (
              <Tooltip label={status.said}>
                <span className="away-chrome-badge away-chrome-badge--warn away-chrome-badge--static">
                  <StatusDot
                    size="sm"
                    style={{ "--matter-status-color": statusColor("warn") } as CSSProperties}
                  />
                  <span className="away-chrome-label" data-holds={holds}>
                    {label}
                  </span>
                </span>
              </Tooltip>
            )}
            {!leaving && status.tryNow && (
              <button
                type="button"
                className="away-chrome-try"
                aria-label={`Try ${status.name} now`}
                aria-busy={status.tryingNow || undefined}
                aria-disabled={status.tryingNow || undefined}
                onClick={() => {
                  setOpen(false);
                  if (!status.tryingNow) status.tryNow?.();
                }}
              >
                <span className="away-try-label" aria-hidden={status.tryingNow || undefined}>
                  Try now
                </span>
                {status.tryingNow && (
                  <span className="away-try-dots">
                    <WorkingDots />
                  </span>
                )}
              </button>
            )}
          </div>
          {open && !leaving && (
            <div className="away-chrome-popover" role="note">
              <p className="away-chrome-popover-title">{status.said}</p>
              {advice && <p className="away-chrome-popover-body">{advice}</p>}
              {status.tryNow && (
                <div className="away-chrome-popover-actions">
                  <Button
                    size="sm"
                    busy={status.tryingNow}
                    onClick={() => {
                      setOpen(false);
                      if (!status.tryingNow) status.tryNow?.();
                    }}
                  >
                    Try now
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </>
    );
  }

  if (spans) {
    return (
      <>
        {live}
        <div className="away-chrome-slot" data-away-status="" data-state="spans">
          <div className="away-chrome-group">
            <Tooltip label={spans.words}>
              <span className="away-chrome-badge away-chrome-badge--warn away-chrome-badge--spans">
                <StatusDot
                  size="sm"
                  style={{ "--matter-status-color": statusColor("warn") } as CSSProperties}
                />
                <span className="away-chrome-spans-text">{trimDots(spans.words)}</span>
              </span>
            </Tooltip>
            {spans.reload && (
              <button type="button" className="away-chrome-try" onClick={spans.reload}>
                Reload
              </button>
            )}
            {onOpenComputer &&
              spans.opens.map(({ computer: id, name }) => (
                <button
                  key={id}
                  type="button"
                  className="away-chrome-try"
                  aria-label={
                    spans.opens.length > 1
                      ? undefined
                      : `Open ${spansTitle ? `${spansTitle} ` : ""}on ${name}`
                  }
                  onClick={() => onOpenComputer(id)}
                >
                  {spans.opens.length > 1 ? `Open on ${name}` : "Open"}
                </button>
              ))}
          </div>
        </div>
      </>
    );
  }

  return live;
}
