import { useRef } from "react";
import { AgentFlow } from "./AgentFlow.tsx";
import { useComputerAway } from "./away.ts";
import type { Fold } from "./flow-types.ts";
import { thoughtsTogether } from "./folding.ts";
import { Chevron, Elapsed, PASS_TICKS, useStep } from "./marks.tsx";
import { FindFold, partHolds, useOpen } from "./transcript-context.tsx";
import { tookTime } from "./turn-lines.ts";
import { workSentence } from "./work-sentences.ts";

/**
 * A turn's line, right under the message it answers, over a hairline: while
 * it works, for how long; while a card waits for the person, that it works,
 * with no time held still, the card's own row saying it waits; once it ended, how long it worked, and the steps
 * it folded under it, if any, which open from it. Where its start isn't known it says
 * what was done instead. A failure or a decline among the folded steps shows
 * on the line, so folding never hides one.
 */
export function TurnFold({
  id,
  fold,
  took,
  live = false,
  waiting = false,
  since,
  unsaid = false,
}: {
  /** Its row's key: where the person left it open is kept by it. */
  id: string;
  fold?: Fold | undefined;
  took?: number | undefined;
  live?: boolean;
  /** A card in the conversation waits for the person: the turn isn't working. */
  waiting?: boolean | undefined;
  since?: number | undefined;
  /** Its turn hasn't begun: its line keeps its room, unsaid, so nothing
   * moves as the turn begins and its line says it works. */
  unsaid?: boolean;
}) {
  const [open, setOpen] = useOpen(`turn:${id}`, (calls) =>
    (fold?.steps ?? []).some((part) => partHolds(part, calls)),
  );
  const failed = fold?.summary.reduce((sum, group) => sum + group.failed, 0) ?? 0;
  const declined = fold?.summary.reduce((sum, group) => sum + group.declined, 0) ?? 0;
  // Its computer away, whether it works now isn't known: nothing counts.
  const away = useComputerAway();
  const words = live ? (
    waiting || away || since === undefined ? (
      "Working"
    ) : (
      <>
        Working for <Elapsed since={since} words />
      </>
    )
  ) : took !== undefined ? (
    `Worked for ${tookTime(took)}`
  ) : (
    workSentence(fold?.summary ?? [])
  );
  // While it works, a light passes along its words, as along a running step's.
  const working = live && !waiting;
  const pass = useRef<HTMLSpanElement>(null);
  useStep(pass, working ? PASS_TICKS : undefined);
  const said = (
    <>
      <span ref={pass} className="conversation-turn-words" data-working={working ? "" : undefined}>
        {words}
      </span>
      {failed > 0 && (
        <span>
          {/* Earlier failures stay on their steps when the person opens the fold. */}
          {" · "}
          {failed} failed {failed === 1 ? "attempt" : "attempts"}
        </span>
      )}
      {declined > 0 && (
        <span className="conversation-tool-declined">
          {words ? " · " : ""}
          {declined} declined
        </span>
      )}
    </>
  );
  return (
    <div
      className="conversation-turn-fold"
      data-open={open && fold ? "" : undefined}
      data-unsaid={unsaid ? "" : undefined}
      aria-hidden={unsaid || undefined}
    >
      {fold ? (
        <button
          type="button"
          className="conversation-turn-head"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {said}
          <Chevron direction="right" />
        </button>
      ) : (
        <p className="conversation-turn-head">{said}</p>
      )}
      {fold && (
        <FindFold foldKey={`turn:${id}`} open={open} className="conversation-turn-steps">
          <AgentFlow parts={thoughtsTogether(fold.steps)} opened />
        </FindFold>
      )}
    </div>
  );
}
