import { ModalBackdrop, ModalPanel } from "@matter/ui";
import { useId, useRef, useState } from "react";
import type { WaitingItem } from "../waiting.ts";
import { type Answers, Asked } from "./HandWaiting.tsx";

/**
 * A request the person started themselves, on the phone: the sheet every
 * confirm of theirs is, over a scrim, with the card's foot. Put away it is
 * cancelled, and gone at once; it is back should the cancel not be taken. Its
 * computer away, nothing of it is answered: it is put away as it is (`onLater`).
 */
export function HandOwnRequest({
  item,
  on,
  away,
  answers,
  onLater,
}: {
  item: Extract<WaitingItem, { kind: "confirmation" }>;
  on: string | undefined;
  away: boolean;
  answers: Answers;
  onLater(): void;
}) {
  const id = useId();
  const named = { titleId: `${id}-title`, saysId: `${id}-says` };
  const stepBack = useRef(null);
  const [leaving, setLeaving] = useState(false);
  if (leaving && !away) return null;
  const cancel = () => {
    setLeaving(true);
    const back = () => setLeaving(false);
    answers.answer(item, { id: item.request.id, decision: "cancelled" }).then(({ ok }) => {
      if (!ok) back();
    }, back);
  };
  return (
    <ModalBackdrop onClose={away ? onLater : cancel} label={`Close ${item.request.title}`}>
      <ModalPanel
        className="hand-card-sheet"
        width="medium"
        aria-labelledby={`${named.titleId} ${named.saysId}`}
      >
        <Asked item={item} on={on} named={named} stepBack={stepBack} answers={answers} />
      </ModalPanel>
    </ModalBackdrop>
  );
}
