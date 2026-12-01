// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { charactersOver } from "../../sdk/agents.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import type { ConversationComposerProps } from "./Composer.tsx";
import { type Chip, contextOfChips } from "./message-draft.ts";

export function useComposerSend(
  {
    draft: { text },
    availability,
    holds,
    onSend,
    onStop,
    onSendNow,
    submit = 0,
    submitByFinger = false,
  }: ConversationComposerProps,
  {
    open,
    row,
    held,
    attaching,
    over,
  }: {
    open: boolean;
    row: readonly Chip[];
    held: readonly GluonRef[];
    attaching: boolean;
    over: boolean;
  },
  onSent: () => void,
) {
  // Why Stop, a command, or handing a message over, failed, until the next
  // try: a message that failed after that shows in the conversation, with
  // its own Try again.
  const [unsent, setUnsent] = useState<Problem>();
  // Words, attachments, chips or all; a message waits for its attachments to
  // be kept. A message sent while its engine connects waits there and goes.
  // Words past Matter's limit stay in the box, and nothing goes.
  const sendable =
    open &&
    availability.kind === "ready" &&
    (text.trim() !== "" || row.length > 0) &&
    !attaching &&
    !over &&
    charactersOver(text) === 0;
  const [sending, setSending] = useState(false);
  const posting = useRef(false);
  const send = async (command = false, finger = false) => {
    if (!sendable || posting.current || holds?.(text)) return;
    posting.current = true;
    setSending(true);
    setUnsent(undefined);
    try {
      await onSend(
        text,
        contextOfChips(row),
        row.flatMap((chip) =>
          chip.kind === "gluon" ? held.filter((gluon) => gluonKey(gluon) === chip.id) : [],
        ),
        { command, finger },
      );
      // Its owner takes what went out of the draft it keeps.
      onSent();
    } catch (error) {
      setUnsent(problemOf(error));
    } finally {
      posting.current = false;
      setSending(false);
    }
  };
  const sendNow = useEffectEvent(() => send(false, submitByFinger));
  const submitted = useRef(submit);
  useEffect(() => {
    if (submit === submitted.current) return;
    submitted.current = submit;
    void sendNow();
  }, [submit]);
  const stop = () => {
    const stopping = onSendNow ?? onStop;
    // One main didn't take leaves it to press again.
    void stopping?.().catch((error) => setUnsent(problemOf(error)));
  };
  return { unsent, setUnsent, sendable, sending, send, stop };
}
