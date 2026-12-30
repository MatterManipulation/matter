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
  useInHand,
  WindowDock,
} from "@matter/ui";
import { HandRow } from "@matter/ui/host";
import * as Effect from "effect/Effect";
import { type ReactNode, useState } from "react";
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
import { updatesLine, waitingUpdates } from "./update-plan.ts";

/** One installed quark on the page: its icon and title, a line about it, and
 * what can be done with it. Its version shows only where
 * it changes what happens, in an update's review. In the hand the row goes to
 * its page, which has all of it, and keeps its switch and a `detail` only
 * for what went wrong or waits (both the caller's to cut down). */
export function QuarkRow({
  title,
  icon,
  detail,
  actions,
  needs,
  onOpen,
}: {
  title: string;
  icon: string | undefined;
  detail: ReactNode;
  actions: ReactNode;
  /** In the hand, a dot at its end for what waits on its page. */
  needs?: string | undefined;
  /** Present while the quark runs, so its page has something to show. */
  onOpen?: () => void;
}) {
  const hand = useInHand();
  const mark = icon ? <QuarkIcon url={icon} /> : <span className="matter-nav-icon" />;
  if (hand)
    return (
      <li>
        <HandRow
          icon={mark}
          name={title}
          line={detail}
          needs={needs}
          end={actions}
          {...(onOpen ? { "aria-label": `Open ${title}`, onClick: onOpen } : {})}
        />
      </li>
    );
  const text = (
    <>
      {mark}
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

import { STEP_WORDS, stoppable, TOOLS_WORDS } from "./quark-build-words.ts";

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
  reviewUpdates(ids: readonly string[]): void;
}) {
  const computer = useComputerId();
  const snapshot = useAtomValue(quarkChangesAtom(computer));
  const unread = useAtomValue(quarkChangesUnreadAtom(computer));
  const dismissed = useAtomValue(dismissedInstallsAtom).ids;
  const dismiss = useAtomSet(dismissedInstallsAtom);
  /** What the page asked and hasn't heard back, and why the last asks
   * failed: kept for the page's life, so Settings drawn again shows both. */
  const asked = useAtomValue(quarkAskedAtom);
  const refusedAt = useAtomValue(quarkRefusedAtom);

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
  const hand = useInHand();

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
      {hand ? (
        <WindowDock
          label="Quarks"
          lead={{
            label: "Ask Matter to make a quark",
            icon: "add",
            quiet: true,
            onSelect: () => onAsk(),
          }}
        >
          <SearchField label="Search quarks" value={query} onValue={setQuery} />
        </WindowDock>
      ) : (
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
            <Tooltip
              label={asked.has("install:folder") ? "Setting it up…" : "Install from folder…"}
            >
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
      )}
      {updates.length > 0 && hand && (
        <HandRow
          name={updatesLine(updates.length)}
          value="Review"
          goes
          disabled={locked}
          onClick={() => reviewUpdates(updates.map((q) => q.id))}
        />
      )}
      {updates.length > 0 && !hand && (
        <div className="quarks-updates">
          <span>{updatesLine(updates.length)}</span>
          <Button
            size="sm"
            variant="primary"
            disabled={locked}
            aria-label={`Review ${updatesLine(updates.length)}`}
            onClick={() => reviewUpdates(updates.map((q) => q.id))}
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
          <section
            key={failure.id}
            className="settings-part"
            aria-label={`${failure.title} installation failed`}
          >
            <h3 className="matter-settings-card-title">{failure.title}</h3>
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
              const why = quark.problem ?? down[quark.id];
              const refused = refusedAt.get(`enable:${quark.installation}`)?.message;
              const says = quark.enabled ? (changed ?? quark.summary) : "Off";
              // In the hand its page says what it is, and its switch that it is off.
              const lines = [
                why ? (
                  <span key="why" className="quarks-problem">
                    {why}
                  </span>
                ) : (
                  !hand && (
                    <span
                      key="says"
                      className="quarks-summary"
                      title={quark.enabled ? says : undefined}
                    >
                      {says}
                    </span>
                  )
                ),
                refused && (
                  <span key="refused" className="quarks-problem" role="alert">
                    {refused}
                  </span>
                ),
                quark.updateProblem && (
                  <span key="unchecked" className="quarks-problem">
                    {quark.updateProblem.message}
                  </span>
                ),
                quark.updateNeedsNewerMatter && (
                  <span key="newer" className="quarks-summary">
                    Update needs a newer Matter
                  </span>
                ),
                update && (
                  <span key="update" className="quarks-summary" title={update}>
                    {update}
                  </span>
                ),
              ].filter(Boolean);
              return (
                <QuarkRow
                  key={quark.id}
                  title={quark.title}
                  icon={quark.icon}
                  needs={quark.update ? `${quark.title} has an update` : undefined}
                  onOpen={openable.includes(quark.id) ? () => onOpen(quark.id) : undefined}
                  detail={lines.length > 0 && lines}
                  actions={
                    <>
                      {quark.update && !hand && (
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
                      {update && !hand && <BringInButton quark={quark} onAsk={onAsk} />}
                      {!hand && quark.updateProblem && canAskToFix(quark.updateProblem) && (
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
    </div>
  );
}
