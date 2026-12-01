import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import {
  Button,
  ListState,
  ProblemNotice,
  SearchField,
  SettingsGroup,
  StatusDot,
  Switch,
  Tooltip,
} from "@matter/ui";
import * as Effect from "effect/Effect";
import { type ReactNode, useEffect, useState } from "react";
import type { DesktopBridge, InstalledQuarkSummary, QuarkBuilding } from "../sdk/desktop.ts";
import { Icon } from "../ui/icons.tsx";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { BRING_IN_LINE, BringInButton, changedLine } from "./changed-quark.tsx";
import { canAskToFix, fixRequest, QuarkProblem } from "./QuarkProblem.tsx";
import { ReviewCard, useReview } from "./ReviewCard.tsx";
import { matchesAll, searchWords } from "./search.ts";
import { useComputerId, useOnTheComputer } from "./shell/connection.tsx";
import {
  dismissedInstallsAtom,
  quarkChangesAtom,
  quarkChangesUnreadAtom,
  withDismissed,
} from "./shell/facts.ts";
import {
  acceptReviewAtom,
  installFolderAtom,
  prepareUpdateAtom,
  quarkAskedAtom,
  quarkRefusedAtom,
  setQuarkEnabledAtom,
} from "./shell/quark-requests.ts";
import { useRequest } from "./shell/use-request.ts";
import { UpdatesCard, updatesLine, waitingUpdates } from "./UpdatesCard.tsx";

/** One installed quark on the page: its icon and title, a line about it, and
 * what can be done with it. Its version shows only where
 * it changes what happens, in an update's review. */
export function QuarkRow({
  title,
  icon,
  detail,
  actions,
  onOpen,
}: {
  title: string;
  icon: string | undefined;
  detail: ReactNode;
  actions: ReactNode;
  /** Present while the quark runs, so its page has something to show. */
  onOpen?: () => void;
}) {
  const text = (
    <>
      {icon ? <QuarkIcon url={icon} /> : <span className="matter-nav-icon" />}
      <span className="quarks-text">
        <span className="quarks-title">{title}</span>
        {detail}
      </span>
    </>
  );
  return (
    <li className="quarks-row">
      {onOpen ? (
        <button type="button" className="quarks-open" aria-label={`Open ${title}`} onClick={onOpen}>
          {text}
          <Icon name="chevronRight" className="quarks-chevron" />
        </button>
      ) : (
        <span className="quarks-open">{text}</span>
      )}
      <span className="quarks-actions">{actions}</span>
    </li>
  );
}

/** What an install is doing while the person waits on it. */
/** What builds quarks waits on while Matter's kit is prepared, a minute or
 * more on a first start under a virus scanner. */
export const TOOLS_WORDS = "Matter is getting its tools ready";
export const STEP_WORDS: Record<QuarkBuilding["step"], string> = {
  packages: "Getting what it needs…",
  building: "Setting it up…",
  installing: "Installing…",
};
/** Whether an install can still be cancelled: until it installs the built package. */
export const stoppable = (building: QuarkBuilding | undefined) =>
  building !== undefined && building.step !== "installing";

export function QuarkBuildProgress({
  building,
  onCancel,
}: {
  building: QuarkBuilding;
  /** Cancels the install shown, by its ID. */
  onCancel(id: string): void;
}) {
  return (
    <div className="quarks-building" role="status">
      <StatusDot pulse />
      <p>
        <strong>{building.title}</strong> {STEP_WORDS[building.step]}
      </p>
      {stoppable(building) && (
        <Button variant="link" onClick={() => onCancel(building.id)}>
          Cancel
        </Button>
      )}
    </div>
  );
}

/** Settings → Quarks: what is installed, in one list with instant search. Changes are saved at once and apply when the quarks
 * restart; Matter's window stays open. */
export function QuarksPanel({
  quarks,
  openable,
  down,
  onOpen,
  onAsk,
  openExternal,
  reviewUpdates,
  onReviewingUpdates,
}: {
  quarks: DesktopBridge["quarks"];
  /** The installed quarks with a page in Settings, where each is removed. */
  openable: readonly string[];
  /** Each quark that is on but can't run, by ID: why, as its page says it. */
  down: Readonly<Record<string, string>>;
  onOpen: (id: string) => void;
  /** Opens Matter's conversation, where its agent makes quarks, with `draft` to send. */
  onAsk: (draft?: string) => void;
  openExternal: (url: string) => void;
  /** The quarks whose updates Matter's mark, the install card or a window
   * asked to review: the card opens with those still waiting, once they're known. */
  reviewUpdates?: readonly string[] | undefined;
  /** The card asked for has opened, so going back here doesn't open it again. */
  onReviewingUpdates?: () => void;
}) {
  const computer = useComputerId();
  const snapshot = useAtomValue(quarkChangesAtom(computer));
  const unread = useAtomValue(quarkChangesUnreadAtom(computer));
  const dismissed = useAtomValue(dismissedInstallsAtom).ids;
  const dismiss = useAtomSet(dismissedInstallsAtom);
  /** The updates on the card while it is open, as they were when it opened. */
  const [reviewing, setReviewing] = useState<InstalledQuarkSummary[]>();
  /** What the page asked and hasn't heard back, and why the last asks
   * failed: kept for the page's life, so Settings drawn again shows both. */
  const asked = useAtomValue(quarkAskedAtom);
  const refusedAt = useAtomValue(quarkRefusedAtom);
  const sayRefused = useAtomSet(quarkRefusedAtom);
  const installFolder = useRequest(installFolderAtom(computer));
  const here = useOnTheComputer();
  const acceptReview = useRequest(acceptReviewAtom(computer));
  const setEnabled = useRequest(setQuarkEnabledAtom(computer));
  const prepareUpdate = useAtomValue(prepareUpdateAtom(computer));
  const keys = [...asked.keys()];
  /** An install while it builds and installs: another install waits for it,
   * but turning a quark off or removing one doesn't, as Matter builds outside
   * its changes. */
  const installing = keys.some((key) => key.startsWith("install:"));
  /** A switch or a review in flight: every other action waits for it. */
  const changing = keys.some((key) => key.startsWith("enable:") || key.startsWith("review:"));
  const problem = refusedAt.get("panel");
  const [query, setQuery] = useState("");
  const reviews = useReview(quarks);

  // Once nothing the page asked is in flight, so the card reviews what the
  // quarks are then; with none left waiting, it has nothing to open.
  const settled = !changing && !installing;
  useEffect(() => {
    if (!reviewUpdates || !snapshot || !settled) return;
    const waiting = waitingUpdates(snapshot).filter((quark) => reviewUpdates.includes(quark.id));
    if (waiting.length) setReviewing((open) => open ?? waiting);
    onReviewingUpdates?.();
  }, [reviewUpdates, snapshot, settled, onReviewingUpdates]);

  /** An update's review, shown by this window; one it can't show any more is discarded. */
  const open = (quark: InstalledQuarkSummary) =>
    void Effect.runPromise(Effect.orElseSucceed(prepareUpdate(quark), () => undefined)).then(
      (review) => review && reviews.show(review),
    );
  /** Accepted, the card closes: the page shows the build, and the rest of it
   * stays usable meanwhile, as for an install from a folder. */
  const accept = () => {
    const taken = reviews.take();
    if (taken) void acceptReview(taken.id);
  };

  if (!snapshot) {
    const failed = unread ?? problem;
    return failed ? (
      <ListState tone="danger">{failed.message}</ListState>
    ) : (
      <ListState tone="loading">Loading quarks…</ListState>
    );
  }

  const words = searchWords(query);
  const matches = (...fields: (string | undefined)[]) => matchesAll(words, ...fields);
  const installed = snapshot.installed.filter((quark) =>
    matches(quark.title, quark.id, quark.summary),
  );
  const locked = changing || installing;
  const { building } = snapshot;
  const canBuild = snapshot.kit === undefined || snapshot.kit.status === "ready";
  const updates = waitingUpdates(snapshot);

  return (
    <div className="quarks-panel">
      <div className="quarks-head">
        <SearchField
          className="quarks-search"
          label="Search quarks"
          value={query}
          onValue={setQuery}
        />
        <Tooltip label="Ask Matter to make a quark">
          <Button icon={<Icon name="add" />} onClick={() => onAsk()} />
        </Tooltip>
        {here ? (
          <Tooltip label={asked.has("install:folder") ? "Setting it up…" : "Install from folder…"}>
            <Button
              icon={<Icon name="folderAdd" />}
              disabled={locked || !canBuild}
              onClick={() => void installFolder()}
            />
          </Tooltip>
        ) : (
          // The folder is chosen on the computer: here the control only says so.
          <Tooltip label="Install from folder in Matter on the computer">
            <Button icon={<Icon name="folderAdd" />} aria-disabled />
          </Tooltip>
        )}
      </div>
      {updates.length > 0 && (
        <div className="quarks-updates">
          <span>{updatesLine(updates.length)}</span>
          <Button
            size="sm"
            variant="primary"
            disabled={locked}
            aria-label={`Review ${updatesLine(updates.length)}`}
            onClick={() => setReviewing(updates)}
          >
            Review
          </Button>
        </div>
      )}
      {building.map((build) => (
        <QuarkBuildProgress
          key={build.id}
          building={build}
          onCancel={(id) => void quarks.cancelInstall(id)}
        />
      ))}
      {snapshot.kit?.status === "preparing" && (
        <div role="status">{TOOLS_WORDS} to install quarks…</div>
      )}
      {/* What keeps quarks from building, which only Matter's agent can repair. */}
      {[
        ...(snapshot.kit?.status === "failed" ? [snapshot.kit.problem] : []),
        ...(snapshot.workshopProblem ? [snapshot.workshopProblem] : []),
        ...(snapshot.preinstalledProblems ?? []),
      ].map((each) => (
        <QuarkProblem
          // Two shipped quarks whose packages can't be read fail alike but for their report.
          key={`${each.code}:${each.message}:${each.report ?? ""}`}
          className="settings-notice"
          problem={each}
          onAskToFix={() => onAsk(fixRequest(each.message))}
        />
      ))}
      {snapshot.failed
        .filter((failure) => failure.by === "person" && !dismissed.has(failure.id))
        .map((failure) => (
          <section key={failure.id} aria-label={`${failure.title} installation failed`}>
            <h3>{failure.title}</h3>
            <QuarkProblem
              className="settings-notice"
              problem={failure.problem}
              source={failure.source}
              onAskToFix={() => onAsk(fixRequest(`${failure.title}: ${failure.problem.message}`))}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Dismiss ${failure.title}`}
              onClick={() => dismiss((before) => withDismissed(before, failure.id))}
            >
              Dismiss
            </Button>
          </section>
        ))}
      {problem && (
        <QuarkProblem
          className="settings-notice"
          problem={problem}
          onAskToFix={() => onAsk(fixRequest(problem.message))}
        />
      )}
      {snapshot.problem && (
        <ProblemNotice className="settings-notice" problem={{ message: snapshot.problem }} />
      )}
      <SettingsGroup title="Installed">
        {installed.length ? (
          <ul className="quarks-list">
            {installed.map((quark) => {
              // A changed quark says what it was changed from, in words, not a path.
              const changed = changedLine(quark);
              // Its bring-in building, the update is on its way, as its page says.
              const bringing = building.some((build) => build.quark === quark.id);
              const update =
                quark.upstreamUpdate &&
                !bringing &&
                `${quark.title} has an update. ${BRING_IN_LINE}`;
              return (
                <QuarkRow
                  key={quark.id}
                  title={quark.title}
                  icon={quark.icon}
                  onOpen={openable.includes(quark.id) ? () => onOpen(quark.id) : undefined}
                  detail={
                    <>
                      {quark.problem ? (
                        <span className="quarks-problem">{quark.problem}</span>
                      ) : down[quark.id] ? (
                        <span className="quarks-problem">{down[quark.id]}</span>
                      ) : !quark.enabled ? (
                        <span className="quarks-summary">Off</span>
                      ) : changed ? (
                        <span className="quarks-summary" title={changed}>
                          {changed}
                        </span>
                      ) : (
                        <span className="quarks-summary" title={quark.summary}>
                          {quark.summary}
                        </span>
                      )}
                      {refusedAt.get(`enable:${quark.installation}`) && (
                        <span className="quarks-problem" role="alert">
                          {refusedAt.get(`enable:${quark.installation}`)?.message}
                        </span>
                      )}
                      {quark.updateProblem && (
                        <span className="quarks-problem">{quark.updateProblem.message}</span>
                      )}
                      {quark.updateNeedsNewerMatter && (
                        <span className="quarks-summary">Update needs a newer Matter</span>
                      )}
                      {update && (
                        <span className="quarks-summary" title={update}>
                          {update}
                        </span>
                      )}
                    </>
                  }
                  actions={
                    <>
                      {quark.update && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={locked || !canBuild}
                          aria-label={`Update ${quark.title}`}
                          onClick={() => open(quark)}
                        >
                          {asked.has(`review:${quark.installation}`) ? "Preparing…" : "Update"}
                        </Button>
                      )}
                      {update && <BringInButton quark={quark} onAsk={onAsk} />}
                      {quark.updateProblem && canAskToFix(quark.updateProblem) && (
                        <Button
                          size="sm"
                          aria-label={`Ask Matter to fix ${quark.title}'s update check`}
                          onClick={() =>
                            onAsk(
                              fixRequest(
                                `${quark.title}'s update can't be checked: ${quark.updateProblem?.message}`,
                              ),
                            )
                          }
                        >
                          Ask Matter to fix it
                        </Button>
                      )}
                      {/* While it turns, the switch already shows where it is going. */}
                      <Switch
                        label={quark.title}
                        checked={asked.get(`enable:${quark.installation}`)?.on ?? quark.enabled}
                        busy={changing}
                        onChange={() => void setEnabled(quark, !quark.enabled)}
                      />
                    </>
                  }
                />
              );
            })}
          </ul>
        ) : (
          <p className="quarks-empty">
            {words.length ? "No installed quark matches." : "No quarks yet."}
          </p>
        )}
      </SettingsGroup>
      {reviews.held && (
        <ReviewCard
          held={reviews.held}
          busy={locked}
          openExternal={openExternal}
          onAsk={onAsk}
          onAccept={accept}
          onCancel={reviews.close}
        />
      )}
      {reviewing && (
        <UpdatesCard
          updates={reviewing}
          quarks={quarks}
          {...(snapshot.kit?.status === "failed"
            ? { cantBuild: snapshot.kit.problem.message }
            : snapshot.kit?.status === "preparing"
              ? { cantBuild: `${TOOLS_WORDS} to install quarks.` }
              : {})}
          openExternal={openExternal}
          onAsk={onAsk}
          onClose={() => setReviewing(undefined)}
          onProblem={(said) => sayRefused((before) => new Map(before).set("panel", said))}
        />
      )}
    </div>
  );
}
