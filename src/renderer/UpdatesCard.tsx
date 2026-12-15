import { Button, ConfirmModal, ProblemNotice } from "@matter/ui";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";
import type {
  DesktopBridge,
  InstalledQuarkSummary,
  QuarkReview,
  QuarksSnapshot,
} from "../sdk/desktop.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { BRING_IN_LINE, BringInButton, bringInRequest } from "./changed-quark.tsx";
import { reviewRequests } from "./review-request.ts";

/** The quarks with an update waiting, a changed quark's original's too: one
 * on its way has none to take. */
export const waitingUpdates = (quarks: QuarksSnapshot): InstalledQuarkSummary[] =>
  quarks.installed.filter(
    (quark) =>
      (quark.update || quark.upstreamUpdate) &&
      !quarks.building.some((build) => build.quark === quark.id),
  );

/** How many wait, as the mark's menu and Settings → Quarks say it. */
export const updatesLine = (count: number) =>
  count === 1 ? "1 quark update" : `${count} quark updates`;

/** A row of the card: its review on the way, here to take or leave, or why it isn't. */
type Row =
  | { state: "preparing" }
  | { state: "ready"; review: QuarkReview; ticked: boolean }
  | { state: "failed"; problem: Problem }
  | { state: "another" }
  /** A changed quark's original's update, which only Matter's agent brings in. */
  | { state: "bringIn" };

/** The version change, or that the code changed when the version stayed. */
function changeOf({ changes, current, quark }: QuarkReview) {
  if (changes && changes.version.from !== changes.version.to)
    return `${changes.version.from} → ${changes.version.to}`;
  return current?.source.kind === "git" ? "New changes" : quark.version;
}

const titles = (items: readonly { title: string }[]) => items.map((item) => item.title).join(", ");

/**
 * The updates waiting, on one card, each taken or left by its tick: its review
 * on its way until it arrives, one at a time so a dozen quarks from a repository
 * never fetch at once. Each stays the exact commit it shows. Update takes the
 * ticked ones and the card closes at once, what they do showing under Matter's
 * mark; what it leaves, Cancel, or the window going discards. Once Cancel is
 * pressed it waits for the discards, and one that failed says why and offers it
 * again.
 */
export function UpdatesCard({
  updates,
  quarks,
  cantBuild,
  openExternal,
  onAsk,
  onClose,
  onProblem,
}: {
  updates: readonly InstalledQuarkSummary[];
  quarks: Pick<DesktopBridge["quarks"], "prepareUpdate" | "acceptUpdates" | "discard">;
  /** Why Matter can't build now, which Update waits on. */
  cantBuild?: string;
  openExternal: (url: string) => void;
  /** Opens Matter's conversation with `draft` to send. */
  onAsk: (draft: string) => void;
  onClose: () => void;
  /** Why the updates couldn't be taken, once the card has closed. */
  onProblem: (problem: Problem) => void;
}) {
  const [rows, setRows] = useState<Readonly<Record<string, Row>>>({});
  const [closing, setClosing] = useState<"closing" | { problem: Problem }>();
  /** The reviews this card holds a copy of, which it must end. */
  const held = useRef(new Map<string, QuarkReview>());
  /** The card has ended: a review still on its way is discarded as it arrives. */
  const ended = useRef(false);
  // Read when used, so a new bridge object never prepares the updates again.
  const bridge = useEffectEvent(() => quarks);
  // The list it opened with, whatever the snapshot does meanwhile.
  const asked = useRef(updates);

  useEffect(() => {
    let alive = true;
    ended.current = false;
    const shown = held.current;
    const discard = (review: QuarkReview) =>
      void bridge()
        .discard(review.id)
        .catch((cause) => toast.error(problemOf(cause).message));
    void (async () => {
      for (const quark of asked.current) {
        if (!alive || ended.current) return;
        const set = (row: Row) => setRows((now) => ({ ...now, [quark.id]: row }));
        if (quark.upstreamUpdate) {
          set({ state: "bringIn" });
          continue;
        }
        const prepared = await bridge()
          .prepareUpdate(quark.id)
          .catch((cause: unknown) => ({ ok: false as const, problem: problemOf(cause) }));
        if (!prepared.ok) {
          if (alive) set({ state: "failed", problem: prepared.problem });
          continue;
        }
        const { review } = prepared;
        if (!alive || ended.current) return discard(review);
        // Its folder now holds another quark: only its own full card says what.
        if (review.kind !== "update" || review.quark.id !== quark.id) {
          discard(review);
          set({ state: "another" });
          continue;
        }
        shown.set(review.id, review);
        set({ state: "ready", review, ticked: true });
      }
    })();
    return () => {
      alive = false;
      // What it still holds goes with the window; a discard that failed is said on Matter's page.
      for (const review of shown.values()) discard(review);
      shown.clear();
    };
  }, []);

  const all = asked.current.map((quark) => ({
    quark,
    row: rows[quark.id] ?? ({ state: "preparing" } as const),
  }));
  const ticked = all.flatMap(({ row }) =>
    row.state === "ready" && row.ticked ? [row.review] : [],
  );
  const preparing = all.some(({ row }) => row.state === "preparing");
  const toggle = (id: string, value: boolean) =>
    setRows((now) => {
      const row = now[id];
      return row?.state === "ready" ? { ...now, [id]: { ...row, ticked: value } } : now;
    });

  const accept = async () => {
    ended.current = true;
    const taken = ticked.map((review) => review.id);
    const left = [...held.current.values()].filter((review) => !taken.includes(review.id));
    held.current.clear();
    onClose();
    for (const review of left)
      void quarks.discard(review.id).catch((cause) => toast.error(problemOf(cause).message));
    const change = await quarks
      .acceptUpdates(taken)
      .catch((cause: unknown) => ({ ok: false as const, problem: problemOf(cause) }));
    if (!change.ok) onProblem(change.problem);
  };

  const cancel = async () => {
    ended.current = true;
    setClosing("closing");
    const left = [...held.current.values()];
    const results = await Promise.allSettled(
      left.map(async (review) => {
        await quarks.discard(review.id);
        held.current.delete(review.id);
      }),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed) setClosing({ problem: problemOf(failed.reason) });
    else onClose();
  };

  const first = asked.current[0];
  // Only changed quarks' updates: only Matter's agent brings them in, so
  // that is what the card does.
  const bringIns = asked.current.filter((quark) => quark.upstreamUpdate);
  const onlyBringIns = bringIns.length === asked.current.length;
  const askToBringIn = () => {
    onAsk(bringIns.map(bringInRequest).join("\n\n"));
    void cancel();
  };
  return (
    <ConfirmModal
      title={
        onlyBringIns
          ? asked.current.length === 1 && first
            ? `${first.title} has an update`
            : `${asked.current.length} quarks have updates`
          : asked.current.length === 1 && first
            ? `Update ${first.title}?`
            : `Update ${asked.current.length} quarks?`
      }
      {...(onlyBringIns
        ? {
            confirmLabel:
              bringIns.length === 1
                ? "Ask Matter to add the update"
                : "Ask Matter to add the updates",
            cancelLabel: "Close",
            onConfirm: askToBringIn,
          }
        : {
            confirmLabel: ticked.length ? `Update ${ticked.length}` : "Update",
            ...(preparing || !ticked.length || cantBuild || closing
              ? { confirmDisabled: true }
              : {}),
            onConfirm: () => void accept(),
          })}
      {...(closing === "closing" ? { cancelLabel: "Closing…", cancelDisabled: true } : {})}
      {...(closing && closing !== "closing" ? { cancelLabel: "Try again" } : {})}
      onCancel={() => void cancel()}
      body={
        <div className="confirm-rows">
          {/* Above the rows, in view however many there are. */}
          {cantBuild && <p className="updates-card-reason">{cantBuild}</p>}
          <ul className="updates-card-rows">
            {all.map(({ quark, row }) => (
              <li
                key={quark.id}
                className="updates-card-row"
                {...(onlyBringIns ? { "data-plain": "" } : {})}
              >
                {row.state === "bringIn" ? (
                  <>
                    {/* No tick to take: only Matter's agent brings it in. Beside
                        ticked rows, an empty place keeps the names in line. */}
                    {!onlyBringIns && <span aria-hidden="true" />}
                    <span className="updates-card-name">{quark.title}</span>
                    <span className="updates-card-version">
                      {quark.version} → {quark.upstreamUpdate?.version}
                    </span>
                    {!onlyBringIns && (
                      <p className="updates-card-note">
                        <BringInButton
                          quark={quark}
                          onAsk={(draft) => {
                            onAsk(draft);
                            void cancel();
                          }}
                        />
                      </p>
                    )}
                    <p className="updates-card-note">{BRING_IN_LINE}</p>
                  </>
                ) : row.state === "ready" ? (
                  <>
                    <label className="updates-card-pick">
                      <input
                        className="matter-checkbox"
                        type="checkbox"
                        checked={row.ticked}
                        disabled={closing !== undefined}
                        onChange={(event) => toggle(quark.id, event.target.checked)}
                      />
                      <span className="updates-card-name">{quark.title}</span>
                    </label>
                    <span className="updates-card-version">{changeOf(row.review)}</span>
                    {row.review.changes?.diff && (
                      <p className="updates-card-note">
                        <Button
                          variant="link"
                          aria-label={`See what changed in ${quark.title}`}
                          onClick={() => {
                            const { diff } = row.review.changes ?? {};
                            if (diff) openExternal(diff);
                          }}
                        >
                          See changes
                        </Button>
                      </p>
                    )}
                    {row.review.changes?.permissionsAdded.length ? (
                      <p className="updates-card-note" data-warn="">
                        Allowed actions added: {titles(row.review.changes.permissionsAdded)}
                      </p>
                    ) : null}
                    {row.review.changes?.permissionsRemoved.length ? (
                      <p className="updates-card-note">
                        Allowed actions removed: {titles(row.review.changes.permissionsRemoved)}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <>
                    <input
                      className="matter-checkbox"
                      type="checkbox"
                      disabled
                      checked={false}
                      aria-label={quark.title}
                    />
                    <span className="updates-card-name">{quark.title}</span>
                    {row.state === "preparing" && (
                      <span className="updates-card-version" role="status">
                        Preparing…
                      </span>
                    )}
                    {row.state === "failed" && (
                      <p className="updates-card-note" data-danger="">
                        {row.problem.message}
                      </p>
                    )}
                    {row.state === "another" && (
                      <p className="updates-card-note">
                        This replaces the quark. Review it in Settings → Quarks.
                      </p>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
          {closing && closing !== "closing" ? (
            <ProblemNotice className="settings-notice" problem={closing.problem} />
          ) : (
            !closing &&
            ticked.length > 0 && (
              <Button variant="link" onClick={() => onAsk(reviewRequests(ticked))}>
                Ask Matter to check the code
              </Button>
            )
          )}
        </div>
      }
    />
  );
}
