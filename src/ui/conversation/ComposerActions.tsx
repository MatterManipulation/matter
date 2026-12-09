// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx

import { type MouseEvent, type RefObject, useState } from "react";
import { Icon } from "../icons.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { useArmed } from "./ApprovalOptions.tsx";
import type { ConversationHost } from "./host.ts";
import { Working } from "./marks.tsx";

export function ComposerActions({
  dictation,
  dictating,
  mine,
  open,
  resting,
  input,
  running,
  stopping,
  onSendNow,
  stop,
  sendable,
  sending,
  sendLabel,
  sendWorking,
  why,
  form,
  onSendClick,
}: {
  dictation: ConversationHost["dictation"];
  dictating: { on: boolean; listening: boolean; writing: boolean };
  mine: boolean;
  open: boolean;
  /** The box is its one line, where Send takes Stop's place as a turn ends. */
  resting: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
  running: boolean;
  stopping: boolean;
  onSendNow: (() => Promise<void>) | undefined;
  stop(): void;
  sendable: boolean;
  sending: boolean;
  /** Worded label for the primary Send pill (e.g. "Compact and send"). */
  sendLabel?: string | undefined;
  /** Active wait label rendered with stepping dots inside the Send pill. */
  sendWorking?: string | undefined;
  /** Why nothing can go yet, though the box takes words: Send says so. */
  why?: string;
  form: string;
  /** Send pressed: with the keys held as it was, and what pressed it. */
  onSendClick(event: MouseEvent): void;
}) {
  const stopLabel = stopping ? "Stopping" : onSendNow ? "Send now" : "Stop";
  // Each Send that took Stop's place in the line waits a moment, so a tap
  // meant to stop never sends the draft.
  const [turns, setTurns] = useState({ running, ended: 0 });
  if (turns.running !== running)
    setTurns({ running, ended: running ? turns.ended : turns.ended + 1 });
  const armed = useArmed(resting && turns.ended > 0, String(turns.ended));
  const explained = !sendable && why !== undefined;
  const stopButton = (
    <button
      type="button"
      className="conversation-stop"
      data-send-now={onSendNow ? "" : undefined}
      aria-label={stopLabel}
      disabled={stopping}
      onClick={stop}
    >
      <Icon name="stop" />
      {onSendNow && <span aria-hidden="true">Send now</span>}
    </button>
  );
  return (
    <>
      {dictation && dictating.on && open && (
        <DictateButton
          listening={dictating.listening && mine}
          writing={dictating.writing}
          onPress={() => {
            // The take writes where the caret is: in this box.
            input.current?.focus();
            void dictation.toggle().catch(() => {});
          }}
        />
      )}
      {running && (onSendNow ? stopButton : <Tooltip label={stopLabel}>{stopButton}</Tooltip>)}
      {/* While a turn runs with nothing to send, Stop stands where Send does. */}
      {(sendable || !running) && (
        <Tooltip
          label={
            sendWorking
              ? sendWorking
              : sending
                ? (sendLabel ?? "Sending")
                : explained && why
                  ? why
                  : (sendLabel ?? "Send")
          }
        >
          <button
            type="submit"
            form={form}
            className="conversation-send"
            data-compact-send={sendWorking || sendLabel ? "" : undefined}
            // Off with a reason, it stays where a pointer or the keyboard
            // reaches it, so its tooltip can say why.
            disabled={((!sendable || sending) && !explained) || !armed}
            aria-disabled={explained || undefined}
            onClick={(event) => {
              // Sent here, with the keys held, rather than by the form.
              event.preventDefault();
              if (sendable && !sending) onSendClick(event);
            }}
          >
            {sendWorking ? (
              <>
                <span>{sendWorking}</span>
                <Working label={sendWorking} />
              </>
            ) : sendLabel ? (
              <span>{sendLabel}</span>
            ) : (
              <Icon name="arrowUp" />
            )}
          </button>
        </Tooltip>
      )}
    </>
  );
}

/** The mic: dictates into the box hands-free, and while it listens there,
 * red, writes what was heard. A press never takes the caret from the box. */
function DictateButton({
  listening,
  writing,
  onPress,
}: {
  listening: boolean;
  /** A take is being written: the mic waits for it. */
  writing: boolean;
  onPress(): void;
}) {
  return (
    <Tooltip label={listening ? "Write what you said" : "Dictate"}>
      <button
        type="button"
        className="conversation-dictate"
        disabled={writing}
        data-listening={listening ? "" : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onPress}
      >
        <Icon name="dictate" />
      </button>
    </Tooltip>
  );
}
