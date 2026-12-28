import { Button, ConfirmModal, ProblemNotice } from "@matter/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { DesktopBridge, QuarkReview } from "../sdk/desktop.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { LIKE_ANY_APP, reviewRows } from "../sdk/review.ts";
import { reviewRequest } from "./review-request.ts";

/** A window's review, from the moment it arrives until it is discarded or
 * taken to install: on its card, closing (its discard asked and awaited), or
 * left open by a discard that failed, which the card says until it closes. */
export type HeldReview =
  | { state: "shown"; review: QuarkReview }
  | { state: "closing"; review: QuarkReview }
  | { state: "failed"; review: QuarkReview; problem: Problem };

/** The review a window's card shows, which the window owns: one whose window
 * goes is discarded with its copy, as Cancel does, since the card covers its
 * window alone, and so is one that arrives after its window went. Taken to
 * install, it is the install's, which ends it whatever happens. Settings →
 * Quarks, a quark's page and the Marketplace window hold theirs here. */
export function useReview(quarks: Pick<DesktopBridge["quarks"], "discard">) {
  const [held, setHeld] = useState<HeldReview>();
  // Known at once, so a window that closes before it draws still discards it.
  const owned = useRef<HeldReview>(undefined);
  const gone = useRef(false);
  // Read when used, so a new bridge object never ends the window's review.
  const bridge = useRef(quarks);
  useEffect(() => {
    bridge.current = quarks;
  }, [quarks]);
  const hold = useCallback((next: HeldReview | undefined) => {
    owned.current = next;
    setHeld(next);
  }, []);
  // The window is gone, Matter's page isn't: a discard that failed is said there.
  const drop = useCallback(
    (review: QuarkReview) =>
      void bridge.current
        .discard(review.id)
        .catch((cause) => toast.error(problemOf(cause).message)),
    [],
  );
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      const left = owned.current;
      hold(undefined);
      // A review closing already waits on its own discard.
      if (left && left.state !== "closing") drop(left.review);
    };
  }, [drop, hold]);

  const show = useCallback(
    (review: QuarkReview) => {
      if (gone.current) drop(review);
      else hold({ state: "shown", review });
    },
    [drop, hold],
  );
  /** Cancel, and Try again after a discard that failed: the card waits for the
   * discard, and goes only once it is done. */
  const close = useCallback(() => {
    const left = owned.current;
    if (!left || left.state === "closing") return;
    const { review } = left;
    hold({ state: "closing", review });
    void bridge.current.discard(review.id).then(
      () => {
        if (!gone.current) hold(undefined);
      },
      (cause: unknown) => {
        const problem = problemOf(cause);
        if (gone.current) toast.error(problem.message);
        else hold({ state: "failed", review, problem });
      },
    );
  }, [hold]);
  /** The card's review, to accept: the window no longer owns it, so nothing
   * the window does discards what installs. Only a review on its card is taken. */
  const take = useCallback(() => {
    const left = owned.current;
    if (left?.state !== "shown") return undefined;
    hold(undefined);
    return left.review;
  }, [hold]);
  return { held, show, close, take };
}

function Row({ label, warn, children }: { label: string; warn?: true; children: ReactNode }) {
  return (
    <div className="confirm-row" data-warn={warn}>
      <dt className="confirm-row-label">{label}</dt>
      <dd className="confirm-row-value">{children}</dd>
    </div>
  );
}

/** The accept card: what quark.json says the quark is, where it comes from and
 * what it may do. Nothing of it runs until its button builds and installs it;
 * Ask Matter to check the code hands Matter's agent the code to read, and the card
 * stays. Once Cancel is pressed it waits for the discard, and one that failed
 * says why and offers it again; nothing installs from it meanwhile. */
export function ReviewCard({
  held,
  busy,
  openExternal,
  onAsk,
  onAccept,
  onCancel,
}: {
  held: HeldReview;
  busy: boolean;
  openExternal: (url: string) => void;
  /** Opens Matter's conversation with `draft` to send. */
  onAsk: (draft: string) => void;
  onAccept: () => void;
  onCancel: () => void;
}) {
  const { review } = held;
  // Going back to the original replaces the person's changed version, as any replacement does.
  const verb = review.returning ? "Replace" : review.kind === "update" ? "Update" : "Install";
  const shown = held.state === "shown";
  return (
    <ConfirmModal
      title={`${verb} ${review.quark.title}?`}
      confirmLabel={verb}
      {...(busy || review.taken || !shown ? { confirmDisabled: true } : {})}
      onConfirm={onAccept}
      {...(held.state === "closing" ? { cancelLabel: "Closing…", cancelDisabled: true } : {})}
      {...(held.state === "failed" ? { cancelLabel: "Try again" } : {})}
      onCancel={onCancel}
      body={
        <div className="confirm-rows">
          <p className="confirm-rows-summary">{review.quark.summary}</p>
          <dl className="confirm-facts">
            {reviewRows(review).map(({ label, value, link, warn }) => (
              <Row key={label} label={label} {...(warn ? { warn } : {})}>
                {link ? (
                  <Button variant="link" onClick={() => openExternal(link)}>
                    {value}
                  </Button>
                ) : (
                  value
                )}
              </Row>
            ))}
          </dl>
          {/* An update's quark is installed, and trusted, already. */}
          {review.kind === "install" && (
            <p className="confirm-rows-summary quarks-trust">{LIKE_ANY_APP}</p>
          )}
          {held.state === "failed" ? (
            <ProblemNotice className="settings-notice" problem={held.problem} />
          ) : review.taken ? (
            <ProblemNotice className="settings-notice" problem={review.taken} />
          ) : (
            shown && (
              <Button variant="link" onClick={() => onAsk(reviewRequest(review))}>
                Ask Matter to check the code
              </Button>
            )
          )}
        </div>
      }
    />
  );
}
