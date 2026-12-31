import { Button } from "@matter/ui";
import { type Asker, Circle, useSheets } from "@matter/ui/host";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { QuarkBuilding, QuarkInstallFailure, QuarksSnapshot } from "../sdk/desktop.ts";
import { sentence } from "../sdk/errors.ts";
import { HandFailures } from "./hand-card/HandFailures.tsx";
import { HandNews } from "./hand-card/HandNews.tsx";
import { MarkCardHead } from "./MarkCardHead.tsx";
import { leaveToMark } from "./motion.ts";
import { NotificationCard } from "./NotificationCard.tsx";
import { canAskToFix } from "./QuarkProblem.tsx";
import { STEP_WORDS, stoppable, TOOLS_WORDS } from "./quark-build-words.ts";

/** What didn't happen, after the quark's name, one or several. */
const FAILED: Record<QuarkInstallFailure["kind"], string> = {
  install: "couldn't be set up",
  update: "couldn't be updated",
  rebuild: "couldn't be made ready for this Matter",
};
const failedWords = ({ kind, problem }: QuarkInstallFailure): string =>
  problem.code === "QUARK_START_FAILED" ? "didn't start" : FAILED[kind];

/** The same in the hand's one line, which its reason follows. */
const FAILED_IN_HAND: Record<QuarkInstallFailure["kind"], string> = {
  install: "didn't install",
  update: "didn't update",
  rebuild: "isn't ready for this Matter",
};
const failedInHand = ({ kind, problem }: QuarkInstallFailure): string =>
  problem.code === "QUARK_START_FAILED" ? "didn't start" : FAILED_IN_HAND[kind];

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
 * dismiss: then they are a card, which a quark's notification or a finished
 * turn waits behind. Otherwise they only report, one line that leaves by
 * itself as other news does. */
export const installsAsk = (installs: UnwatchedInstalls | undefined) =>
  installs !== undefined && installs.failed.length > 0;

/** What the installs under way say: what they are, and where they stand. */
function reported({ pass, tools, building, waiting }: UnwatchedInstalls) {
  const [only] = building;
  const lone = only && building.length + waiting === 1 ? only : undefined;
  const steps = [
    ...(tools ? [`${TOOLS_WORDS}…`] : []),
    ...(lone ? [] : building).map((build) => `${build.title}: ${STEP_WORDS[build.step]}`),
    ...(lone && !tools ? [STEP_WORDS[lone.step]] : []),
    ...(waiting > 0 && building.length > 0 ? [`${waiting} more waiting`] : []),
  ];
  return {
    title: pass
      ? "Updating your quarks for this Matter"
      : (lone?.title ?? `Installing ${building.length + waiting} quarks`),
    about: steps.join(" · ") || undefined,
  };
}

/** The installs still under way beside a failure, as one sentence. */
function others({ building, waiting }: UnwatchedInstalls): string {
  const more = building.length + waiting;
  if (more === 0) return "";
  const [only] = building;
  return more === 1 && only ? `${only.title} is still installing.` : `${more} more are installing.`;
}

/**
 * The installs no window shows, an agent's, updates taken together or what
 * Matter builds again. Under way they are one line of news, with Cancel while
 * a lone one can be. Failed they are a card that stays until dismissed: what
 * it means for the person in their words, with its update when that is the
 * way back, or Matter's agent when they can fix it; several at once are a row
 * each. A tool's words never show here. While a window shows a dialog, it
 * hides (waiting.css). In the hand each is one line over the bar, several
 * failures how many, opening a sheet of them.
 */
export function InstallCard({
  installs,
  onCancel,
  onAskToFix,
  onUpdate,
  openOf,
  askerOf = () => ({ kind: "matter" }),
  onDismiss,
  onGone,
}: {
  installs: UnwatchedInstalls;
  /** A quark's ring in the hand, by its ID. */
  askerOf?(quark: string): Asker;
  /** Cancels an install the card shows, by its build's ID. */
  onCancel(id: string): void;
  /** Hands a failure to Matter's agent. */
  onAskToFix(failure: QuarkInstallFailure): void;
  /** Opens these quarks' updates for the person to review. */
  onUpdate(quarkIds: string[]): void;
  /** What opens where a failed quark is, its page or the Marketplace; none
   * where neither is a window here. */
  openOf(failure: QuarkInstallFailure): (() => void) | undefined;
  /** Dismisses failures, by their IDs. */
  onDismiss(ids: readonly string[]): void;
  /** The line of installs under way left, by itself or put away. */
  onGone(): void;
}) {
  const card = useRef<HTMLElement>(null);
  const title = useId();
  const sheets = useSheets();
  /** In the hand, whether the several that failed are listed on their sheet. */
  const [listed, setListed] = useState(false);
  const { pass, building, waiting, failed, updatable } = installs;
  const [first, ...rest] = failed;
  if (!first) {
    const { title, about } = reported(installs);
    const [build] = building;
    const lone = build && building.length + waiting === 1 ? build : undefined;
    const cancels = lone && lone.by !== "matter" && stoppable(lone);
    const said = sheets && lone && !pass ? `Installing ${lone.title}` : title;
    return (
      <NotificationCard
        kind="installs"
        label={said}
        title={said}
        about={about}
        {...(lone ? { asker: askerOf(lone.quark) } : {})}
        onDismiss={onGone}
        onGone={onGone}
        act={
          cancels && (
            <Circle icon="close" label={`Cancel ${lone.title}`} onPress={() => onCancel(lone.id)} />
          )
        }
      >
        {build && cancels && (
          <Button size="sm" aria-label={`Cancel ${build.title}`} onClick={() => onCancel(build.id)}>
            Cancel
          </Button>
        )}
      </NotificationCard>
    );
  }
  const lone = rest.length === 0;
  const alike = rest.every((failure) => failedWords(failure) === failedWords(first));
  const updates = failed.filter((failure) => updatable.includes(failure.id));
  /** What gets a failure right again: its update, or Matter's agent. */
  const fix = (failure: QuarkInstallFailure) => {
    const variant = lone ? { variant: "primary" as const } : {};
    if (updatable.includes(failure.id))
      return (
        <Button
          size="sm"
          {...variant}
          aria-label={`Update ${failure.title}`}
          onClick={() => onUpdate([failure.quark])}
        >
          Update
        </Button>
      );
    if (!canAskToFix(failure.problem, failure.source)) return null;
    return (
      <Button
        size="sm"
        {...variant}
        aria-label={`Ask Matter to fix ${failure.title}`}
        onClick={() => onAskToFix(failure)}
      >
        Ask Matter to fix it
      </Button>
    );
  };
  const more = others(installs);
  if (sheets) {
    /** Its one act: the update that is its way back, or Matter's agent. The
     * sheet of several goes as it starts: what it opens would lie under it. */
    const actOf = (failure: QuarkInstallFailure) =>
      updatable.includes(failure.id) ? (
        <Circle
          icon="reload"
          label={`Update ${failure.title}`}
          onPress={() => {
            setListed(false);
            onUpdate([failure.quark]);
          }}
        />
      ) : canAskToFix(failure.problem, failure.source) ? (
        <Circle
          icon="tool"
          label={`Ask Matter to fix ${failure.title}`}
          onPress={() => {
            setListed(false);
            onAskToFix(failure);
          }}
        />
      ) : null;
    const said = lone
      ? `${first.title} ${failedInHand(first)}`
      : `${failed.length} quarks ${alike ? failedInHand(first) : "have a problem"}`;
    const which = failed.map((failure) => failure.title).join(", ");
    return (
      <>
        <HandNews
          ref={card}
          data-kind="installs"
          data-failed=""
          asker={lone ? askerOf(first.quark) : { kind: "matter" }}
          title={said}
          says={
            more
              ? `${lone ? sentence(first.reason) : `${which}.`} ${more}`
              : lone
                ? first.reason
                : which
          }
          onOpen={lone ? openOf(first) : () => setListed(true)}
          onAway={() => onDismiss(failed.map((failure) => failure.id))}
        >
          {lone && actOf(first)}
        </HandNews>
        {listed && !lone && (
          <HandFailures
            title={said}
            failed={failed}
            askerOf={askerOf}
            actOf={actOf}
            onClose={() => setListed(false)}
          />
        )}
      </>
    );
  }
  return createPortal(
    <section
      ref={card}
      role="status"
      aria-labelledby={title}
      className="mark-card notification-card install-card matter-glass"
      data-kind="installs"
      data-matter-overlay=""
    >
      <MarkCardHead
        titleId={title}
        asks
        title={
          lone
            ? `${first.title} ${failedWords(first)}`
            : `${failed.length} quarks ${alike ? failedWords(first) : "have a problem"}`
        }
        onOpen={lone ? openOf(first) : undefined}
        onAway={() =>
          leaveToMark(card.current, () => onDismiss(failed.map((failure) => failure.id)))
        }
        away="Dismiss"
      >
        {updates.length > 1 && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => onUpdate(updates.map((failure) => failure.quark))}
          >
            Update all
          </Button>
        )}
      </MarkCardHead>
      {lone ? (
        <div className="mark-card-row">
          <p className="mark-card-body">{`${sentence(first.reason)} ${more}`.trim()}</p>
          {fix(first)}
        </div>
      ) : (
        <ul className="mark-card-rows">
          {failed.map((failure) => (
            <li key={failure.id} className="mark-card-row">
              <p className="mark-card-body">
                <strong>{failure.title}</strong>
                {alike ? "" : ` ${failedWords(failure)}.`} {sentence(failure.reason)}
              </p>
              {fix(failure)}
            </li>
          ))}
          {more && (
            <li className="mark-card-row">
              <p className="mark-card-body">{more}</p>
            </li>
          )}
        </ul>
      )}
    </section>,
    document.body,
  );
}
