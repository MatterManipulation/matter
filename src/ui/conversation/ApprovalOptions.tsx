// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ComposerPendingApprovalActions.tsx
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { DECLINE_NOTE_MAX } from "../../sdk/agent-controls.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { useFingerAnswer } from "../hand.ts";
import { Icon } from "../icons.tsx";
import { usePopoverMenu } from "../menu.tsx";
import { Button } from "../primitives.tsx";
import { Risen } from "../sheet.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { optionRoles } from "./asked-what.ts";
import { enterSends, NO_KEYS } from "./composing.ts";
import { useConversationComputer } from "./host.ts";
import { lostLine, useLostAnswer } from "./lost-answers.ts";
import { useAnswerNote } from "./question-drafts.ts";
import type { ConversationApproval as ApprovalView } from "./types.ts";
import { useFinger } from "./use-finger.ts";

/** How long the answers of an item shown without the person picking it wait. */
const HOLD_MS = 600;

/** Whether an item's answers take a click yet: at once when the person picked
 * it, a moment after it showed otherwise, and a moment again after it moved
 * to another `place` (what stands before it changed), so a click meant for
 * what was there before can't answer it. What calls it is keyed by its
 * item's ID, so each item waits a moment of its own, `ms` long. */
export function useArmed(held: boolean, place = "", ms = HOLD_MS): boolean {
  /** The place it last waited its moment in. */
  const [waited, setWaited] = useState<string>();
  useEffect(() => {
    if (waited === place) return;
    const timer = setTimeout(() => setWaited(place), ms);
    return () => clearTimeout(timer);
  }, [waited, place, ms]);
  return waited === place || !held;
}

/** The one way an approval's answer goes, whatever draws its options: one at a
 * time, none while it is held (`armed` false: a card just shown, its computer
 * away). One that didn't reach the agent leaves it to be answered again, and
 * says so (`trouble`); one that did takes the approval away. */
export function useApprovalAnswer({
  approval,
  conversation,
  answer,
  armed,
}: {
  approval: ApprovalView;
  /** The conversation whose agent asks it, on the computer it is drawn for:
   * an answer lost on the way there says so (`sendAnswer`). */
  conversation: ConversationAddress | undefined;
  answer(option: string, note?: string): Promise<boolean>;
  armed: boolean;
}) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const touch = useFingerAnswer();
  const computer = useConversationComputer();
  const ask = conversation && ({ owner: conversation, kind: "approval", id: approval.id } as const);
  const [note, setNote, answered] = useAnswerNote(computer, ask);
  // A second click can land before `sending` disables the buttons.
  const answering = useRef(false);
  const pick = async (option: string, why?: string) => {
    if (answering.current || !armed) return;
    answering.current = true;
    const went = touch.press();
    setSending(true);
    setFailed(false);
    // One that went with its computer's socket says so, kept above the card (`sendAnswer`).
    if (await answer(option, why).catch(() => false)) {
      answered();
      return went();
    }
    answering.current = false;
    setSending(false);
    setFailed(true);
  };
  const lost = useLostAnswer(computer, ask);
  const sent = lost?.sent.kind === "approval" ? lost.sent.option : undefined;
  const trouble =
    lost && !sending
      ? {
          said: lostLine(lost, approval.options.find((each) => each.id === sent)?.name),
          role: "status" as const,
        }
      : failed
        ? { said: "The answer didn't reach the agent.", role: "alert" as const }
        : undefined;
  return { pick, sending, trouble, capture: touch.capture, note: [note, setNote] as const };
}

/** What allowing once is called: "Allow", unless the engine's name for it
 * says how far it goes ("Allow for this turn"). */
export const allowLabel = ({ name }: ApprovalView["options"][number]): string =>
  /^(allow|yes)( once)?$/i.test(name) ? "Allow" : name;

/** Keeps Enter, pressed for something else, from taking a dangerous answer. */
export const noEnter = (danger: boolean) => (event: KeyboardEvent) => {
  if (danger && event.key === "Enter") event.preventDefault();
};

/**
 * The engine's options for an approval, at the end of its row: Decline,
 * quiet, then Allow, the one filled button. What else the engine offers and
 * declining with a reason share "…"; a lone extra is a quiet button beside
 * Decline. One answer goes at a time:
 * the options wait for it, and come back, saying so, when it didn't reach
 * the agent; one that did takes the approval away. Allowing a deletion, or
 * what the engine asks no single key allow (`defaultToNo`), never takes an
 * Enter meant for something else. `armed` false holds them, as a request
 * that just appeared does. The reason's field takes the row: Enter sends, with words or
 * without, Escape or Back returns to the options.
 */
export function ApprovalOptions({
  approval,
  about,
  answer,
  armed = true,
  aside,
  carded = false,
  conversation,
}: {
  approval: ApprovalView;
  /** The conversation whose agent asks it, on the computer it is drawn for:
   * an answer lost on the way there says so (`sendAnswer`). */
  conversation?: ConversationAddress | undefined;
  /** The ID of the element saying what is asked: each option's name ends
   * with it, so no two requests' options are named alike. */
  about: string;
  answer(option: string, note?: string): Promise<boolean>;
  armed?: boolean;
  /** What starts the row, before the options. */
  aside?: ReactNode;
  /** On a card of its own, whose one row holds what is asked too: Decline has
   * an edge, and whatever else there is to answer is behind "…". */
  carded?: boolean;
}) {
  const named = useId();
  const finger = useFinger();
  const {
    pick,
    sending,
    trouble,
    capture,
    note: [note, setNote],
  } = useApprovalAnswer({ approval, conversation, answer, armed });
  // Kept from before the card went, it opens with it, and takes no focus by itself.
  const [declining, setDeclining] = useState<"kept" | "asked" | false>(note !== "" && "kept");
  const reason = useRef<HTMLInputElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [backToMore, setBackToMore] = useState(false);
  const held = sending || !armed;
  const menu = usePopoverMenu(held);
  const { allow, decline, more: rest } = optionRoles(approval.options);
  const careful = approval.toolKind === "delete" || approval.defaultToNo === true;
  // The field takes the focus as it opens; closed, its trigger has it again.
  useEffect(() => {
    if (declining === "asked") reason.current?.focus();
  }, [declining]);
  useEffect(() => {
    if (declining || !backToMore) return;
    more.current?.focus();
    setBackToMore(false);
  }, [declining, backToMore]);
  const back = () => {
    setDeclining(false);
    setBackToMore(true);
  };
  const button = (id: string, label: string, props: Parameters<typeof Button>[0]) => (
    <Button
      size="sm"
      id={`${named}-${id}`}
      aria-labelledby={`${named}-${id} ${about}`}
      disabled={held}
      {...props}
    >
      {label}
    </Button>
  );
  const offers = [
    ...rest.map((option) => ({
      label: option.name,
      run: () => void pick(option.id),
      allows: option.kind === "allow_once" || option.kind === "allow_always",
    })),
    ...(decline
      ? [{ label: "Decline and say why…", run: () => setDeclining("asked"), allows: false }]
      : []),
  ];
  const item = ({ label, run, allows }: (typeof offers)[number]) => (
    <button
      key={label}
      type="button"
      role="menuitem"
      className="matter-menu-item"
      onKeyDown={noEnter(careful && allows)}
      onClick={() => {
        menu.close();
        run();
      }}
    >
      <span className="matter-menu-check" aria-hidden="true" />
      <span className="matter-menu-name">{label}</span>
    </button>
  );
  const only = offers.length === 1 && !carded ? offers[0] : undefined;
  return (
    <>
      {declining && decline ? (
        <div
          className="matter-conversation conversation-approval-options conversation-decline"
          {...capture}
        >
          <span id={`${named}-reason`} hidden>
            Reason to {decline.name.toLowerCase()}
          </span>
          <input
            ref={reason}
            className="matter-field conversation-decline-field"
            data-size="sm"
            aria-labelledby={`${named}-reason ${about}`}
            placeholder="Why, or what to do instead (optional)"
            enterKeyHint={finger ? "done" : "send"}
            maxLength={DECLINE_NOTE_MAX}
            value={note}
            disabled={sending}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                // Under a finger the button sends; Return sends nothing by the thumb.
                if (enterSends(NO_KEYS, note, "enter", finger))
                  void pick(decline.id, note.trim() || undefined);
              } else if (event.key === "Escape") {
                // The field closes, not what holds it.
                event.preventDefault();
                back();
              }
            }}
          />
          {button("back", "Back", { variant: "ghost", disabled: sending, onClick: back })}
          {button("send", decline.name, {
            onClick: () => void pick(decline.id, note.trim() || undefined),
          })}
        </div>
      ) : (
        <div className="matter-conversation conversation-approval-options" {...capture}>
          {aside}
          <span className="conversation-approval-buttons">
            {decline &&
              button("decline", decline.name, {
                ...(carded ? {} : { variant: "ghost" as const }),
                onClick: () => void pick(decline.id),
              })}
            {only &&
              button("more", only.label, {
                ref: more,
                variant: "ghost",
                onKeyDown: noEnter(careful && only.allows),
                onClick: only.run,
              })}
            {allow &&
              button("allow", allowLabel(allow), {
                variant: "primary",
                onKeyDown: noEnter(careful),
                onClick: () => void pick(allow.id),
              })}
            {offers.length > 0 && !only && (
              <span ref={menu.wrap} className="matter-menu-field">
                <Tooltip label="More choices">
                  <button
                    ref={(element) => {
                      menu.trigger.current = element;
                      more.current = element;
                    }}
                    type="button"
                    className="matter-menu-button conversation-approval-more"
                    id={`${named}-more`}
                    aria-label="More choices"
                    aria-haspopup="menu"
                    aria-expanded={menu.open}
                    disabled={held}
                    onClick={() => menu.setOpen(!menu.open)}
                  >
                    <Icon name="more" />
                  </button>
                </Tooltip>
                {menu.open && (
                  <Risen className="matter-conversation" opener={menu.wrap} onClose={menu.close}>
                    <div
                      role="menu"
                      aria-label="More choices"
                      className="matter-menu conversation-approval-menu"
                      onKeyDown={menu.onKeyDown}
                    >
                      {offers.map(item)}
                    </div>
                  </Risen>
                )}
              </span>
            )}
          </span>
        </div>
      )}
      {trouble && (
        <p className="confirm-note-status" data-error="true" role={trouble.role}>
          {trouble.said}
        </p>
      )}
    </>
  );
}
