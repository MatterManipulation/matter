import { Button, ModalBackdrop, ModalPanel } from "@matter/ui";
import { type ReactNode, useEffect, useId, useState } from "react";
import {
  type PressFor,
  type ReachedComputer,
  standingOfFailure,
  type UpdateOutcome,
  unpressed,
  whatStops,
  workingNow,
} from "../contract/computers.ts";
import { problemOf } from "../sdk/errors.ts";
import { isIpcFailure } from "../sdk/ipc-failure.ts";
import type { UpdateReady } from "../sdk/updates.ts";
import { WaitingWords } from "../ui/waiting.tsx";

/** What the sheet asks of this computer's roster: this computer's agents
 * working, as another computer reads them; what a press would meet at each
 * other; and the press itself. */
type Roster = {
  working(): Promise<number>;
  pressFor(id: string, to: string): Promise<PressFor>;
  update(id: string, from: string, to: string): Promise<UpdateOutcome>;
};

/** Where one other computer stands in the sheet: being checked, read, or
 * not reached; then, from Update, pressed and how its press went, or left
 * out. */
type Line =
  | { readonly kind: "checking" }
  | { readonly kind: "read"; readonly read: PressFor }
  | { readonly kind: "away"; readonly cause: unknown }
  | { readonly kind: "asked" }
  | { readonly kind: "ended"; readonly outcome: UpdateOutcome }
  | { readonly kind: "notReached"; readonly cause: unknown }
  | { readonly kind: "notAsked" };

/** Where the sheet is: choosing; updating, the presses out or answered;
 * this computer restarting; or its restart refused, with why. */
type Phase =
  | { readonly kind: "choosing" }
  | { readonly kind: "updating" }
  | { readonly kind: "restarting" }
  | { readonly kind: "refused"; readonly why: string };

/** Restart into `ready` asks first, in this sheet, where other computers
 * are added here: an installer is Install, each computer's own. */
export const asksFirst = (ready: UpdateReady, others: readonly ReachedComputer[]): boolean =>
  ready.how === "restart" && others.length > 0;

const tickable = (line: Line): line is { kind: "read"; read: PressFor & { kind: "press" } } =>
  line.kind === "read" && line.read.kind === "press" && line.read.press.kind === "ready";

/** A read or a press that couldn't reach that computer, in a few words. */
const awayWords = (cause: unknown): string => {
  const code = isIpcFailure(cause) ? cause.code : undefined;
  if (code === "COMPUTER_OFF") return "Off here.";
  if (standingOfFailure(code).kind === "unpaired") return "No longer lets this computer in.";
  return "Not connected.";
};

/** One computer's quiet line. The release is the title's, never said again. */
const said = (line: Line): ReactNode => {
  switch (line.kind) {
    case "checking":
      return <WaitingWords>Checking</WaitingWords>;
    case "away":
    case "notReached":
      return awayWords(line.cause);
    case "notAsked":
      return "Not asked: update it from its row.";
    case "asked":
      return "Updating…";
    case "read": {
      const { read } = line;
      if (read.kind === "current") return "Already up to date.";
      if (read.kind === "devRun") return "A development run: nothing to update from here.";
      if (read.press.kind !== "ready") return unpressed(read.press.kind, undefined);
      return `Updates and restarts, and ${whatStops(read.press.working)}`;
    }
    case "ended": {
      const { outcome } = line;
      switch (outcome.kind) {
        case "restarting":
          return "Updating…";
        case "refused":
          return `Still on ${outcome.version}. ${unpressed(outcome.why, undefined)}`;
        case "unanswered":
          return "No answer: update it from its row if it didn't.";
        case "changed":
          return "Its release changed: update it from its row.";
      }
    }
  }
};

/**
 * Restart into `release`, the update ready here, with other computers added:
 * says what will happen before anything does, this computer restarting last
 * with its agents working (`working`, its server's count), and each other
 * computer in a line of what a press would meet there (`pressFor`, read once
 * as it opens), ticked where a press would work. Update waits until every
 * line is read, and fixes the choice: each ticked computer gets the press
 * its row's Update sends (`update`, the two releases read), once, and each
 * unticked one says it wasn't asked. From then Restart now restarts this
 * computer at any moment, the presses sent going on there by themselves;
 * once every press says it restarts, this computer restarts by itself, and
 * any other end stays on the sheet until the person presses Restart now. A
 * restart refused here says so in place, with Close.
 */
export function UpdateAllSheet({
  release,
  computers,
  roster,
  onRestart,
  onClose,
}: {
  release: string;
  computers: readonly ReachedComputer[];
  roster: Roster;
  /** This computer's own restart: refused, its promise says why. */
  onRestart(): Promise<void>;
  onClose(): void;
}) {
  const heading = useId();
  const [working, setWorking] = useState<number>();
  const [lines, setLines] = useState<ReadonlyMap<string, Line>>(
    () => new Map(computers.map(({ id }) => [id, { kind: "checking" }])),
  );
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  /** The computers pressed at Update: ticked for the sheet's life. */
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const [phase, setPhase] = useState<Phase>({ kind: "choosing" });
  /** Every press sent says its computer restarts. */
  const [allRestarting, setAllRestarting] = useState(false);
  const lineOf = (id: string, line: Line) => setLines((now) => new Map(now).set(id, line));
  // Read once, as it opens: this computer's agents, and what a press would meet at each other.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for the sheet's life.
  useEffect(() => {
    roster.working().then(setWorking, () => setWorking(0));
    for (const { id } of computers)
      roster.pressFor(id, release).then(
        (read) => lineOf(id, { kind: "read", read }),
        (cause: unknown) => lineOf(id, { kind: "away", cause }),
      );
  }, []);
  const restart = () => {
    setPhase({ kind: "restarting" });
    onRestart().catch((cause: unknown) => {
      const { message } = problemOf(cause);
      setPhase({ kind: "refused", why: message.endsWith(".") ? message : `${message}.` });
    });
  };
  const checked = [...lines.values()].every((line) => line.kind !== "checking");
  const update = () => {
    setPhase({ kind: "updating" });
    const asked = computers.flatMap(({ id }) => {
      const line = lines.get(id);
      if (!line || !tickable(line) || line.read.from === undefined) return [];
      if (unticked.has(id)) {
        lineOf(id, { kind: "notAsked" });
        return [];
      }
      const from = line.read.from;
      setPressed((now) => new Set(now).add(id));
      lineOf(id, { kind: "asked" });
      return [
        roster.update(id, from, release).then(
          (outcome): boolean => {
            lineOf(id, { kind: "ended", outcome });
            return outcome.kind === "restarting";
          },
          (cause: unknown) => {
            lineOf(id, { kind: "notReached", cause });
            return false;
          },
        ),
      ];
    });
    // Every press says it restarts: this computer follows by itself. Any
    // other end waits for the person, who reads it first.
    void Promise.all(asked).then((restarting) => {
      if (restarting.every(Boolean)) setAllRestarting(true);
    });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once every press says it restarts.
  useEffect(() => {
    if (allRestarting && phase.kind === "updating") restart();
  }, [allRestarting]);
  const choosing = phase.kind === "choosing";
  return (
    <ModalBackdrop onClose={onClose} dismissible={choosing} label="Close Update">
      <ModalPanel
        className="matter-confirm-modal update-all-sheet"
        width="medium"
        aria-labelledby={heading}
      >
        <h2 className="matter-confirm-title" id={heading}>
          Update to Matter {release}
        </h2>
        <div className="matter-confirm-body">
          <p>
            This computer restarts last, and what runs here stops.
            {working === undefined ? "" : workingNow(working)}
          </p>
          <ul className="updates-card-rows">
            {computers.map(({ id, name }) => {
              const line = lines.get(id) ?? { kind: "checking" };
              const can = choosing && tickable(line);
              return (
                <li key={id} className="updates-card-row update-all-computer">
                  <label className="updates-card-pick">
                    <input
                      className="matter-checkbox"
                      type="checkbox"
                      checked={choosing ? can && !unticked.has(id) : pressed.has(id)}
                      disabled={!can}
                      onChange={(event) =>
                        setUnticked((now) => {
                          const next = new Set(now);
                          if (event.target.checked) next.delete(id);
                          else next.add(id);
                          return next;
                        })
                      }
                    />
                    <span className="updates-card-name">{name}</span>
                  </label>
                  <p className="updates-card-note">{said(line)}</p>
                </li>
              );
            })}
          </ul>
          {phase.kind === "refused" && (
            <p className="updates-card-reason" role="alert">
              This computer didn't restart: {phase.why}
            </p>
          )}
        </div>
        <div className="matter-confirm-actions">
          {choosing ? (
            <>
              <Button onClick={onClose} data-modal-initial-focus="">
                Cancel
              </Button>
              <Button
                className="matter-confirm-action"
                variant="primary"
                disabled={!checked}
                onClick={update}
              >
                Update
              </Button>
            </>
          ) : phase.kind === "refused" ? (
            <Button onClick={onClose}>Close</Button>
          ) : (
            <>
              <Button onClick={onClose}>Close</Button>
              <Button
                className="matter-confirm-action"
                variant="primary"
                disabled={phase.kind === "restarting"}
                onClick={restart}
              >
                Restart now
              </Button>
            </>
          )}
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
