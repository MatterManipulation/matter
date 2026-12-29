import { useSyncExternalStore } from "react";
import { Icon } from "../icons.tsx";
import { Button } from "../primitives.tsx";
import type { Outgoing } from "./outbox.ts";
import { tookTime } from "./turn-lines.ts";

/** Whether the page is in front, as the person sees it: shown, not hidden
 * behind another app or tab. A waiting message goes by itself only then. */
function onShowing(changed: () => void) {
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
}
export const usePageInFront = (): boolean =>
  useSyncExternalStore(onShowing, () => document.visibilityState === "visible");

/** Where a waiting message is, as its row says it: waiting for its computer
 * (or its conversation read again), for the page to be in front, kept from
 * going as the conversation went on meanwhile, or with the conversation it
 * was written in gone (replaced by a new one), which it never goes to. */
export type WaitingFor = "computer" | "front" | "person" | "gone";

/**
 * The person's messages that wait for their computer, drawn last in the
 * conversation, each with its words: one that waits says what for, with
 * Edit and Remove, which one its computer didn't answer doesn't offer (only
 * Remove once the conversation it was written in is gone); one that waited
 * and didn't go (the conversation went on meanwhile) says how long it waited,
 * with Send, Edit and Remove. Never twice what the away line above already
 * says.
 */
export function WaitingMessages({
  waiting,
  name,
  waitsFor,
  unkept,
  now,
  send,
  edit,
  remove,
}: {
  waiting: readonly Outgoing[];
  /** Its computer's name, as the person knows it. */
  name: string;
  /** What each waits for now. */
  waitsFor: (going: Outgoing) => WaitingFor;
  /** Those this device couldn't keep: they wait only while Matter stays open. */
  unkept: ReadonlySet<string> | undefined;
  now: number;
  send(going: Outgoing): void;
  edit(going: Outgoing): void;
  remove(going: Outgoing): void;
}) {
  if (!waiting.length) return null;
  const reasons = waiting.map((going) => ({
    what: waitsFor(going),
    isUnkept: unkept?.has(going.message.id) === true,
  }));
  return (
    <ul className="conversation-waiting" aria-label="Waiting to send">
      {waiting.map((going, index) => {
        const current = reasons[index];
        if (!current) return null;
        const { what, isUnkept } = current;
        const next = reasons[index + 1];
        // Group consecutive simple computer-waits so "Waits for <computer>" is
        // said once at the foot of the group rather than repeated on every item.
        const groupedWithNext =
          what === "computer" && !isUnkept && next?.what === "computer" && !next.isUnkept;
        const held = what === "person";
        const files = [
          ...(going.message.attachments ?? []).map((each) => ({
            id: each.id,
            name: each.name,
            staged: false,
          })),
          ...(going.stagedAttachments ?? []).map((each) => ({
            id: each.id,
            name: each.name,
            staged: true,
          })),
        ];
        return (
          <li key={going.message.id} className="conversation-waiting-message">
            {(going.message.text || files.length > 0) && (
              <div className="conversation-user-text conversation-waiting-bubble">
                {going.message.text && (
                  <p className="conversation-waiting-text">{going.message.text}</p>
                )}
                {files.length > 0 && (
                  <div className="conversation-user-carried conversation-waiting-carried">
                    <ul
                      className="conversation-attached conversation-waiting-files"
                      aria-label="Attached"
                    >
                      {files.map((file) => (
                        <li
                          key={file.id}
                          className="conversation-attachment"
                          data-kind="file"
                          data-state={file.staged ? "staged" : undefined}
                        >
                          <Icon name="file" className="conversation-attachment-file" />
                          <span className="conversation-attachment-name">{file.name}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            <div className="conversation-waiting-meta">
              {!groupedWithNext && (
                <span className="conversation-waiting-line">
                  {what === "computer" && (
                    <Icon name="clock" className="conversation-waiting-clock" aria-hidden="true" />
                  )}
                  {what === "gone"
                    ? going.standing.state === "resending"
                      ? "The conversation it was written in is gone. It may have arrived there, so it wasn't sent again."
                      : "The conversation it was written in is gone, so it wasn't sent."
                    : held
                      ? `Waited ${tookTime(Math.max(0, now - going.at))}. The conversation went on meanwhile, so it wasn't sent.`
                      : what === "front"
                        ? "Sends when Matter is in front."
                        : `Waits for ${name}`}
                  {isUnkept && " It isn't kept: it waits only while Matter stays open."}
                </span>
              )}
              {held && (
                <Button size="sm" variant="primary" onClick={() => send(going)}>
                  Send
                </Button>
              )}
              {/* One its computer didn't answer may be there: it can't be taken back,
                  and can only be removed once the conversation it went to is gone. */}
              {going.standing.state === "waiting" && (
                <button
                  type="button"
                  className="conversation-waiting-act"
                  onClick={() => edit(going)}
                >
                  Edit
                </button>
              )}
              {(going.standing.state === "waiting" || what === "gone") && (
                <button
                  type="button"
                  className="conversation-waiting-act"
                  onClick={() => remove(going)}
                >
                  Remove
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
