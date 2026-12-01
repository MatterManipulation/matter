import { StatusDot } from "@matter/ui";
import { useState } from "react";
import type { DesktopBridge, QuarksSnapshot } from "../sdk/desktop.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { BRING_IN_LINE, BringInButton } from "./changed-quark.tsx";
import { fixRequest, QuarkProblem } from "./QuarkProblem.tsx";
import { QuarkBuildProgress } from "./QuarksPanel.tsx";
import { ReviewCard, useReview } from "./ReviewCard.tsx";

/** A quark's update on its own page, as Matter's last check found it,
 * taken as Settings → Quarks takes one: reviewed, then built and installed
 * while the page shows how far it got. Nothing when there's none. */
export function QuarkUpdateNotice({
  quarkId,
  snapshot,
  quarks,
  openExternal,
  onAsk,
}: {
  quarkId: string;
  /** The quarks as Matter last announced them. */
  snapshot: QuarksSnapshot | undefined;
  quarks: DesktopBridge["quarks"];
  openExternal: (url: string) => void;
  /** Opens Matter's conversation with `draft` to send. */
  onAsk: (draft: string) => void;
}) {
  const reviews = useReview(quarks);
  const [busy, setBusy] = useState<"preparing" | "updating">();
  const [problem, setProblem] = useState<Problem>();
  const quark = snapshot?.installed.find((each) => each.id === quarkId);
  const building = snapshot?.building.find((build) => build.quark === quarkId);
  const canBuild = snapshot?.kit === undefined || snapshot.kit.status === "ready";

  const prepare = async () => {
    setProblem(undefined);
    setBusy("preparing");
    const prepared = await quarks
      .prepareUpdate(quarkId)
      .catch((cause: unknown) => ({ ok: false, problem: problemOf(cause) }) as const);
    setBusy(undefined);
    if (prepared.ok) reviews.show(prepared.review);
    else setProblem(prepared.problem);
  };
  const accept = async () => {
    const taken = reviews.take();
    if (!taken) return;
    setBusy("updating");
    const changed = await quarks
      .accept(taken.id)
      .catch((cause: unknown) => ({ ok: false, problem: problemOf(cause) }) as const);
    setBusy(undefined);
    // A cancelled install is what the person asked for: nothing to say.
    if (!changed.ok && changed.problem.code !== "QUARK_INSTALL_CANCELLED")
      setProblem(changed.problem);
  };

  return (
    <>
      {!building && quark?.upstreamUpdate && (
        <div className="quark-notice" role="status">
          <StatusDot tone="warn" />
          <span>{quark.title} has an update</span>
          <BringInButton quark={quark} onAsk={onAsk} />
          <span className="quark-notice-line">{BRING_IN_LINE}</span>
        </div>
      )}
      {building ? (
        <QuarkBuildProgress building={building} onCancel={(id) => void quarks.cancelInstall(id)} />
      ) : (
        quark?.update && (
          <div className="quark-notice" role="status">
            <StatusDot tone="warn" />
            <span>{quark.title} has an update</span>
            <button
              type="button"
              className="quark-link"
              disabled={busy !== undefined || !canBuild}
              onClick={() => void prepare()}
            >
              {busy === "preparing" ? "Preparing…" : busy === "updating" ? "Updating…" : "Update…"}
            </button>
          </div>
        )
      )}
      {!building && quark?.updateNeedsNewerMatter && (
        <div className="quark-notice" role="status">
          <span>Update needs a newer Matter</span>
        </div>
      )}
      {/* Why its source couldn't be checked, as Settings → Quarks says it: an
          unreachable repository never reads as having no update. */}
      {!building && quark?.updateProblem && (
        <QuarkProblem
          problem={quark.updateProblem}
          onAskToFix={() =>
            onAsk(
              fixRequest(
                `${quark.title}'s update can't be checked: ${quark.updateProblem?.message}`,
              ),
            )
          }
        />
      )}
      {problem && (
        <QuarkProblem
          problem={problem}
          onAskToFix={() =>
            onAsk(
              fixRequest(
                quark ? `${quark.title}'s update failed: ${problem.message}` : problem.message,
              ),
            )
          }
        />
      )}
      {reviews.held && (
        <ReviewCard
          held={reviews.held}
          busy={busy !== undefined}
          openExternal={openExternal}
          onAsk={onAsk}
          onCancel={reviews.close}
          onAccept={() => void accept()}
        />
      )}
    </>
  );
}
