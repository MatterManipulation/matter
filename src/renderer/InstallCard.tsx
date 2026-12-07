import { Button, StatusDot } from "@matter/ui";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { QuarkBuilding, QuarkInstallFailure, QuarksSnapshot } from "../sdk/desktop.ts";
import { sentence } from "../sdk/errors.ts";
import { markLayout, STAGE_MARK_WIDTH } from "./nucleus-streams.ts";
import { canAskToFix } from "./QuarkProblem.tsx";
import { STEP_WORDS, stoppable, TOOLS_WORDS } from "./quark-build-words.ts";

/** What didn't happen, beside the quark's name. A quark Matter couldn't build
 * again for this Matter has nothing more to say there than its reason, under
 * the card's title. */
const FAILED: Record<QuarkInstallFailure["kind"], string | undefined> = {
  install: "Not installed",
  update: "Not updated",
  rebuild: undefined,
};

/** The installs no window shows: the builds an agent, Matter or updates taken
 * together started, the quarks waiting to be built again for this Matter or
 * for their turn among those updates, and the failures the person hasn't
 * dismissed. */
export interface UnwatchedInstalls {
  /** Matter is building quarks again for this version of it. */
  pass: boolean;
  /** Matter's kit is being prepared, which every build waits on. */
  tools: boolean;
  building: QuarkBuilding[];
  /** How many wait to be built again, not building yet. */
  waiting: number;
  failed: QuarkInstallFailure[];
  /** The rows among `failed`, by their IDs, Matter couldn't build again whose
   * marketplace offers an update: the update is their way back, so they offer
   * it. By row, as the same quark may fail on another computer, whose row
   * offers none. */
  updatable: string[];
}

/** What the card shows, or nothing: a build the person started shows where
 * they started it. `rebuilding` are the quarks waiting to be built again. */
export function unwatchedInstalls(
  quarks: QuarksSnapshot | undefined,
  rebuilding: readonly string[],
  dismissed: ReadonlySet<string>,
): UnwatchedInstalls | undefined {
  if (!quarks) return undefined;
  const building = quarks.building.filter((build) => build.by !== "person");
  const busy = new Set(quarks.building.map((build) => build.quark));
  const again = rebuilding.filter((id) => !busy.has(id)).length;
  const waiting = again + (quarks.waiting ?? []).filter((id) => !busy.has(id)).length;
  const failed = quarks.failed.filter(
    (failure) => failure.by !== "person" && !dismissed.has(failure.id),
  );
  if (!building.length && !waiting && !failed.length) return undefined;
  const pass = again > 0 || [...building, ...failed].some((each) => each.kind === "rebuild");
  // Only a rebuild offers its update here: a failed update needs a different commit.
  const updatable = failed
    .filter(
      (failure) =>
        failure.kind === "rebuild" &&
        quarks.installed.some((quark) => quark.id === failure.quark && quark.update),
    )
    .map((failure) => failure.id);
  return { pass, tools: quarks.kit?.status === "preparing", building, waiting, failed, updatable };
}

/** Whether the installs wait for the person, on a failure to fix, update or
 * dismiss: then they hang from the mark as a card, which a quark's
 * notification or a finished turn's card waits behind. Otherwise they only
 * report, on one line beside the mark. */
export const installsAsk = (installs: UnwatchedInstalls | undefined) =>
  installs !== undefined && installs.failed.length > 0;

/** What the card's rows say, on one line. */
function oneLine({ pass, tools, building, waiting }: UnwatchedInstalls): string {
  return [
    ...(pass ? ["Updating your quarks for this Matter"] : []),
    ...(tools ? [`${TOOLS_WORDS}…`] : []),
    ...building.map((build) => `${build.title}: ${STEP_WORDS[build.step]}`),
    ...(waiting > 0 ? [`${waiting} more waiting`] : []),
  ].join(" · ");
}

/**
 * The installs no window shows, an agent's, updates taken together or what
 * Matter builds again, on one glass card hanging from Matter's mark while the
 * person waits on them: first, while Matter's tools are made ready, a row
 * saying so, as every build waits on them; a row for each quark building,
 * with its step, and for each that failed, what it means for them in their
 * words, with its update when that is the way back, or Matter's agent when
 * they can fix it, until dismissed; then how many more wait. A tool's words
 * never show here. While nothing failed it only reports, so it covers no
 * window: it is one line in the title row left of the mark, whole on hover,
 * and the card opens while the focus is in the line or the card (waiting.css).
 * Done, it goes: the quarks run. While a window shows a dialog, it hides.
 */
export function InstallCard({
  installs,
  drop,
  beside,
  onCancel,
  onAskToFix,
  onUpdate,
  onDismiss,
}: {
  installs: UnwatchedInstalls;
  /** Where what hangs from the mark starts. */
  drop: number;
  /** What stands beside the mark in the title row, where its line goes;
   * none while the mark is on the stage. */
  beside: HTMLElement | null;
  /** Cancels an install the card shows, by its build's ID. */
  onCancel(id: string): void;
  /** Hands a failure to Matter's agent. */
  onAskToFix(failure: QuarkInstallFailure): void;
  /** Opens these quarks' updates for the person to review. */
  onUpdate(quarkIds: string[]): void;
  /** Dismisses one failure, by its ID. */
  onDismiss(id: string): void;
}) {
  const { pass, tools, building, waiting, failed, updatable } = installs;
  const title = pass ? "Updating your quarks for this Matter" : undefined;
  const all = updatable.length > 1;
  const reports = !installsAsk(installs);
  const line = reports ? oneLine(installs) : "";
  return createPortal(
    <div
      role="status"
      aria-label={title ?? "Installing quarks"}
      className="install-notice"
      data-reports={reports || undefined}
      data-matter-overlay=""
      style={
        {
          "--waiting-top": `${drop}px`,
          // On the stage it sits beside the mark there.
          "--mark-middle": `${markLayout(STAGE_MARK_WIDTH, 1).centre.y}px`,
          "--mark-half": `${STAGE_MARK_WIDTH / 2}px`,
        } as CSSProperties
      }
    >
      {reports && (
        <button type="button" className="install-notice-line" title={line}>
          <StatusDot pulse />
          <span>{line}</span>
        </button>
      )}
      <section className="notification-card install-card matter-glass">
        {(title || all) && (
          <div className="install-card-head">
            {title && <p className="install-card-title">{title}</p>}
            {all && (
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  onUpdate(
                    failed
                      .filter((failure) => updatable.includes(failure.id))
                      .map((failure) => failure.quark),
                  )
                }
              >
                Update all
              </Button>
            )}
          </div>
        )}
        <ul className="install-card-rows">
          {tools && (
            <li className="install-card-row">
              <StatusDot pulse />
              <span className="install-card-name">{TOOLS_WORDS}…</span>
            </li>
          )}
          {building.map((build) => (
            <li key={build.id} className="install-card-row">
              <StatusDot pulse />
              <span className="install-card-name" title={build.title}>
                {build.title}
              </span>
              <span className="install-card-state">{STEP_WORDS[build.step]}</span>
              {build.by !== "matter" && stoppable(build) && (
                <Button
                  variant="link"
                  aria-label={`Cancel ${build.title}`}
                  onClick={() => onCancel(build.id)}
                >
                  Cancel
                </Button>
              )}
            </li>
          ))}
          {failed.map((failure) => {
            const state =
              failure.problem.code === "QUARK_START_FAILED" ? undefined : FAILED[failure.kind];
            return (
              <li key={failure.id} className="install-card-row">
                <StatusDot tone="danger" />
                <span className="install-card-name" title={failure.title}>
                  {failure.title}
                </span>
                {state && <span className="install-card-state">{state}</span>}
                <p className="install-card-reason">{sentence(failure.reason)}</p>
                <div className="install-card-actions">
                  {updatable.includes(failure.id) ? (
                    <Button
                      size="sm"
                      // One filled button a card: Update all, at its head, when it shows.
                      {...(all ? {} : { variant: "primary" as const })}
                      aria-label={`Update ${failure.title}`}
                      onClick={() => onUpdate([failure.quark])}
                    >
                      Update
                    </Button>
                  ) : canAskToFix(failure.problem, failure.source) ? (
                    <Button
                      size="sm"
                      aria-label={`Ask Matter to fix ${failure.title}`}
                      onClick={() => onAskToFix(failure)}
                    >
                      Ask Matter to fix it
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Dismiss ${failure.title}`}
                    onClick={() => onDismiss(failure.id)}
                  >
                    Dismiss
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
        {waiting > 0 && <p className="install-card-more">{waiting} more waiting</p>}
      </section>
    </div>,
    beside ?? document.body,
  );
}
