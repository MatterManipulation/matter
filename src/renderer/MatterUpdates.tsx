import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { Button } from "@matter/ui";
import * as Atom from "effect/reactivity/Atom";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { CHECK_FOR_UPDATES, checkWords, FEED_STALE } from "../contract/update-words.ts";
import type { UpdateReady, UpdatesView } from "../sdk/updates.ts";
import { useShownWait } from "../ui/shown-wait.ts";
import { OnTheComputer } from "./on-the-computer.tsx";
import { Setting } from "./settings/Setting.tsx";
import { factsAtom } from "./shell/computers.ts";
import { updatesAtom } from "./shell/facts.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import { openSettingsAtom } from "./shell/settings.ts";

/** What the button for a ready update says, and what shows once it's pressed:
 * Restart starts Matter again; Install closes it and opens the installer,
 * and promises nothing past that. */
const TAKES = {
  restart: { label: "Restart", taking: "Matter is restarting…" },
  install: { label: "Install", taking: "Matter is closing…" },
} as const satisfies Record<UpdateReady["how"], { label: string; taking: string }>;

/** On a page with no computer of its own (a phone's), each computer it holds
 * with an update ready: none of one away or under its Update's press, whose
 * own line says where it stands. */
const readyElsewhereAtom = Atom.make((get) => {
  const held = get(connectionsAtom);
  if (held.here) return [];
  const facts = get(factsAtom);
  return held.all.flatMap(({ computer, state }) => {
    const ready = get(updatesAtom(computer.id))?.ready;
    const says = ready && state.kind === "live" && !facts[computer.id]?.pressed;
    return says
      ? [{ computer: computer.id, line: `Matter ${ready.version} is ready on ${computer.name}` }]
      : [];
  });
});

/** Each of those as a line of home, whose `open` shows Settings → About there. */
export function useReadyElsewhere() {
  const openSettings = useAtomSet(openSettingsAtom);
  return useAtomValue(readyElsewhereAtom).map(({ computer, line }) => ({
    computer,
    line,
    open: () => openSettings({ target: { page: "about", setting: "version" }, on: { computer } }),
  }));
}

/** Whether the last check has a line: beside a version ready to run, only a
 * newer one's download, or a full disk, which the person frees, as nothing
 * else a check finds changes what they can do. */
function checkShows({ status, ready }: UpdatesView): boolean {
  if (status.kind === "off") return false;
  return (
    !ready ||
    ["downloading", "unpacking", "freshDownload", "outOfReach", "noSpace"].includes(status.kind)
  );
}

/** What a check under way says, once its wait has lasted: what it finds
 * (a download) is said in its place as it comes. */
const CHECKING = checkWords({ kind: "checking" }) ?? "";

function CheckStatus({ view, away }: { view: UpdatesView; away: boolean }) {
  const { status } = view;
  const words = checkWords(status);
  const staleSuffix = away ? " · when last reached" : "";
  switch (status.kind) {
    case "off":
      return null;
    case "checking":
    case "upToDate":
      return (
        <span>
          {words}
          {staleSuffix}
        </span>
      );
    case "downloading":
      return (
        <span className="settings-update-line">
          <span>
            {words}
            {staleSuffix}
          </span>
          <progress
            className="settings-row-progress"
            value={status.received}
            max={status.size}
            aria-label={`Downloading Matter ${status.version}`}
          />
        </span>
      );
    case "unpacking":
      return (
        <span className="settings-update-line">
          <span>
            {words}
            {staleSuffix}
          </span>
          <progress
            className="settings-row-progress"
            aria-label={`Unpacking Matter ${status.version}`}
          />
        </span>
      );
    case "freshDownload":
    case "outOfReach":
      return (
        <span>
          {words}
          {staleSuffix}
        </span>
      );
    case "noSpace":
    case "failed":
      return (
        <span role="alert">
          {words}
          {staleSuffix}
        </span>
      );
  }
}

/**
 * Settings → About's single row for Matter's version and update state: the
 * version as the row's name-level fact, the update state as its description,
 * and the one action (Check for updates, Restart, Install, or Open download
 * page) as its button. Preserves keyboard focus when Restart/Install replaces
 * Check for updates.
 */
export function MatterPanel({
  view,
  applying,
  away = false,
  onApply,
  onDownload,
  onCheck,
}: {
  /** Undefined until main first answers, a moment after Settings opens. */
  view: UpdatesView | undefined;
  applying: boolean;
  /** True while viewing an away computer's last-known update state. */
  away?: boolean;
  /** None where this page can't take it (an install, away from that
   * computer): it says "Update from Matter on computer.". */
  onApply?: () => void;
  onDownload(): void;
  /** Checks for an update now, settled once the check has ended. */
  onCheck(): Promise<void>;
}) {
  const [pressed, setPressed] = useState(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  const statusKind = view?.status.kind;
  const finding = statusKind === "downloading" || statusKind === "unpacking";
  const waiting = useShownWait(pressed && !finding ? CHECKING : null);

  const actionKind: "apply" | "download" | "check" | "none" = !view
    ? "none"
    : view.ready
      ? onApply
        ? "apply"
        : "none"
      : statusKind === "freshDownload" || statusKind === "outOfReach"
        ? "download"
        : statusKind !== "off"
          ? "check"
          : "none";

  // When Check for updates finishes (especially when Restart or Install
  // replaces it), keep keyboard focus on the action button rather than
  // letting it drop to document.body.
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    if (actionKind === "check" && pressed) return;
    if (actionKind === "apply" && applying) return;
    restoreFocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || active === actionRef.current) {
      actionRef.current?.focus();
    }
  }, [actionKind, pressed, applying]);

  const pressCheck = () => {
    restoreFocus.current = true;
    setPressed(true);
    void onCheck().finally(() => setPressed(false));
  };

  if (!view) {
    return (
      <Setting
        id="version"
        name="Version"
        description={<span role="status">Reading Matter's version…</span>}
      />
    );
  }

  let description: ReactNode;
  if (view.ready) {
    const readyLine = applying
      ? TAKES[view.ready.how].taking
      : `Matter ${view.ready.version} is ready`;
    description = (
      <span>
        {readyLine}
        {away && !applying ? " · when last reached" : ""}
      </span>
    );
  } else if (waiting !== null && !finding) {
    description = <span role="status">{waiting}</span>;
  } else if (checkShows(view)) {
    description = <CheckStatus view={view} away={away} />;
  }

  let control: ReactNode;
  if (view.ready) {
    control = onApply ? (
      <Button ref={actionRef} size="sm" variant="primary" disabled={applying} onClick={onApply}>
        {TAKES[view.ready.how].label}
      </Button>
    ) : (
      <OnTheComputer act="Update" />
    );
  } else if (statusKind === "freshDownload" || statusKind === "outOfReach") {
    control = (
      <Button ref={actionRef} size="sm" onClick={onDownload}>
        Open download page
      </Button>
    );
  } else if (statusKind !== "off") {
    control = (
      <Button ref={actionRef} size="sm" variant="ghost" disabled={pressed} onClick={pressCheck}>
        {CHECK_FOR_UPDATES}
      </Button>
    );
  }

  const notes: ReactNode[] = [];
  if (view.ready && checkShows(view)) {
    const needsDownload = statusKind === "freshDownload" || statusKind === "outOfReach";
    notes.push(
      <div key="secondary" className="about-update-note-row">
        <CheckStatus view={view} away={away} />
        {needsDownload && (
          <Button size="sm" variant="link" onClick={onDownload}>
            Open download page
          </Button>
        )}
      </div>,
    );
  }
  if (view.didntStart) {
    notes.push(
      <div key="didntStart">
        Matter {view.didntStart} didn't start, so you're on the previous version. Matter will try
        the next update.
      </div>,
    );
  }
  if (view.feedStale) {
    notes.push(
      <div key="feedStale" className="about-update-note-row">
        <span role="alert">{FEED_STALE}. The newest Matter is on its download page.</span>
        <Button size="sm" variant="link" onClick={onDownload}>
          Open download page
        </Button>
      </div>,
    );
  }

  return (
    <Setting
      id="version"
      name={`Version ${view.version}`}
      description={description}
      note={notes.length > 0 ? <div className="about-update-notes">{notes}</div> : undefined}
    >
      {control}
    </Setting>
  );
}
