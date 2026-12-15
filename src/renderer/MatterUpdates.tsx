import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { Button } from "@matter/ui";
import * as Atom from "effect/reactivity/Atom";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { PageUpdatesView } from "../contract/channels.ts";
import { CHECK_FOR_UPDATES, checkWords, FEED_STALE } from "../contract/update-words.ts";
import type { UpdateReady } from "../sdk/updates.ts";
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

/** One line of Matter's own update in the mark's menu, with what its button
 * does, or that it is done on the computer; `computer`, whose it is on a
 * page with none of its own. */
export type UpdateOffer = {
  line: string;
  label?: string;
  run?: () => void;
  onTheComputer?: true;
  computer?: string;
};

/** Matter's own update as the mark's menu offers it, beside the quarks':
 * only while the person has something to do about it, or Matter is taking
 * it. A version ready to run, and beside it a newer one's download or a full
 * disk, each on its line, as Settings → About says them under Version. */
export function updateOffers(
  view: PageUpdatesView | undefined,
  applying: boolean,
  /** No `apply` but in the computer's own window: it says to update from Matter on the computer. */
  act: { apply?: () => void; download(): void },
): UpdateOffer[] {
  if (!view) return [];
  const { ready, status } = view;
  return [
    ...(ready
      ? [
          applying
            ? { line: TAKES[ready.how].taking }
            : {
                line: `Matter ${ready.version} is ready`,
                ...(act.apply
                  ? { label: TAKES[ready.how].label, run: act.apply }
                  : { onTheComputer: true as const }),
              },
        ]
      : []),
    ...(status.kind === "freshDownload" || status.kind === "outOfReach"
      ? [
          {
            line: checkWords(status) ?? `Matter ${status.version}`,
            label: "Open download page",
            run: act.download,
          },
        ]
      : status.kind === "noSpace"
        ? [{ line: noSpaceLine(status.version) }]
        : []),
    ...(view.feedStale
      ? [{ line: FEED_STALE, label: "Open download page", run: act.download }]
      : []),
  ];
}

/** A connected computer's Matter update, ready there. */
interface ReadyOn {
  readonly computer: string;
  readonly name: string;
  readonly version: string;
}

const NONE_READY: readonly ReadyOn[] = [];
const sameReady = (a: readonly ReadyOn[], b: readonly ReadyOn[]) =>
  a.length === b.length &&
  a.every(
    (each, at) =>
      each.computer === b[at]?.computer &&
      each.name === b[at]?.name &&
      each.version === b[at]?.version,
  );

/** On a page with no computer of its own (a phone's), what each computer it
 * holds says is ready, in the page's order: none of one away or under its
 * Update's press, whose own line says where it stands. A page with a
 * computer of its own says that one's alone (`updateOffers`). Unchanged
 * rows keep their value, so a download's progress there or a roster change
 * draws nothing. */
const readyElsewhereAtom = Atom.make((get): readonly ReadyOn[] => {
  const held = get(connectionsAtom);
  if (held.here) return NONE_READY;
  const facts = get(factsAtom);
  return held.all.flatMap(({ computer, state }) => {
    if (state.kind !== "live" || facts[computer.id]?.pressed) return [];
    const ready = get(updatesAtom(computer.id))?.ready;
    return ready ? [{ computer: computer.id, name: computer.name, version: ready.version }] : [];
  });
}).pipe(Atom.withEquality(sameReady));

/** Each connected computer's ready update on a page with none, a line each,
 * whose Open shows Settings → About at that computer. */
export function useReadyElsewhere(): UpdateOffer[] {
  const openSettings = useAtomSet(openSettingsAtom);
  return useAtomValue(readyElsewhereAtom).map(({ computer, name, version }) => ({
    line: `Matter ${version} is ready on ${name}`,
    label: "Open",
    run: () => openSettings({ target: { page: "about", setting: "version" }, on: { computer } }),
    computer,
  }));
}

/** What the mark's menu and Settings say of an update a full disk stopped. */
const noSpaceLine = (version: string) =>
  checkWords({ kind: "noSpace", version }) ?? `Matter ${version}`;

/** Whether the last check has a line: beside a version ready to run, only a
 * newer one's download, or a full disk, which the person frees, as nothing
 * else a check finds changes what they can do. */
function checkShows({ status, ready }: PageUpdatesView): boolean {
  if (status.kind === "off") return false;
  return (
    !ready ||
    ["downloading", "unpacking", "freshDownload", "outOfReach", "noSpace"].includes(status.kind)
  );
}

/** What a check under way says, once its wait has lasted: what it finds
 * (a download) is said in its place as it comes. */
const CHECKING = checkWords({ kind: "checking" }) ?? "";

function CheckStatus({ view, away }: { view: PageUpdatesView; away: boolean }) {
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
  onLeaveTestBuilds,
  onDownload,
  onCheck,
}: {
  /** Undefined until main first answers, a moment after Settings opens. */
  view: PageUpdatesView | undefined;
  applying: boolean;
  /** True while viewing an away computer's last-known update state. */
  away?: boolean;
  /** None where the update can't be taken from this page (an install, on
   * a page that isn't that computer's window): it says "Update from Matter
   * on computer.". */
  onApply?: () => void;
  /** Stops following test builds and restarts into Stable: none in a page
   * on another device. */
  onLeaveTestBuilds?: () => void;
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
  if (view.testBuilds) {
    notes.push(
      <div key="testBuilds" className="about-update-note-row">
        <span>
          {applying && !view.ready
            ? TAKES.restart.taking
            : view.testBuilds.following
              ? "Following test builds"
              : "Running a test build"}
        </span>
        {onLeaveTestBuilds && (
          <Button size="sm" variant="link" disabled={applying || away} onClick={onLeaveTestBuilds}>
            Leave test builds
          </Button>
        )}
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
