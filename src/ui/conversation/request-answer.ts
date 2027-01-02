import { useMemo, useRef, useState } from "react";
import {
  type ConfirmationRequest,
  type ConfirmationResolution,
  postureOf,
} from "../../sdk/confirmations.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import { useFingerAnswer } from "../hand.ts";
import { useComputerAway } from "./away.ts";
import { useConversationComputer } from "./host.ts";
import { lostLine, useLostAnswer } from "./lost-answers.ts";
import { useAnswerNote } from "./question-drafts.ts";
import { COMPUTER_DIDNT_ANSWER } from "./unknown-outcome.ts";

/** How main took an answer: `ok` false when the request had already ended,
 * with why when something else stopped it. */
export type RequestAnswered = { ok: true } | { ok: false; problem?: Problem };

/** What declining `request` is called. */
export const declineOf = ({
  declineLabel,
  caller,
}: Pick<ConfirmationRequest, "declineLabel" | "caller">): string =>
  declineLabel ?? (postureOf(caller) === "person" ? "Cancel" : "Decline");

/** What the person answers a request Matter holds with, however it is drawn:
 * the value only they can type, the name typed to confirm, a note for the
 * agent, and the one way an answer goes. One main didn't take says why
 * (`troubles`) and leaves the request as it was. `armed` false holds it. */
export function useRequestAnswer({
  request,
  answer,
  armed,
}: {
  request: ConfirmationRequest;
  answer(resolution: ConfirmationResolution): Promise<RequestAnswered>;
  armed: boolean;
}) {
  const touch = useFingerAnswer();
  const computer = useConversationComputer();
  const ask = { kind: "confirmation", id: request.id } as const;
  const [note, setNote, answerTaken] = useAnswerNote(computer, ask);
  const [inputValue, setInputValue] = useState("");
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Problem | "ended" | "unreached">();
  // A second click or key can land before `sending` disables the buttons.
  const answering = useRef(false);
  // The pattern crosses the bridge: one that doesn't compile leaves the
  // request unapprovable, which fails closed.
  const pattern = useMemo(() => {
    if (!request.input?.pattern) return null;
    try {
      return new RegExp(request.input.pattern);
    } catch {
      return "invalid" as const;
    }
  }, [request.input?.pattern]);
  // Sent verbatim: a password may begin or end with a space.
  const inputSatisfied =
    !request.input ||
    (pattern !== "invalid" &&
      inputValue.length > 0 &&
      (pattern === null || pattern.test(inputValue)));
  // Exactly as asked: the name of what is at stake, character for character.
  const typedSatisfied = !request.typeToConfirm || typed === request.typeToConfirm;
  // Its computer away, nothing it holds is answered, a cancel included: what
  // is typed stays, and its way out is the card's own.
  const away = useComputerAway();
  const send = async (
    decision: "confirmed" | "cancelled",
    more: { alternative?: true; note?: string } = {},
  ) => {
    if (answering.current || away) return;
    answering.current = true;
    const went = touch.press();
    const kept = more.note?.trim();
    setSending(true);
    setProblem(undefined);
    // Done only once main has taken it: the request leaves then.
    const answered = await answer({
      id: request.id,
      decision,
      ...(more.alternative ? { alternative: true } : {}),
      ...(decision === "cancelled" && kept ? { note: kept } : {}),
      ...(decision === "confirmed" && inputValue ? { inputValue } : {}),
    }).catch((): "unreached" => "unreached");
    answering.current = false;
    setSending(false);
    if (answered === "unreached") setProblem("unreached");
    else if (!answered.ok) setProblem(answered.problem ?? "ended");
    else {
      answerTaken();
      went();
    }
  };
  // An answer its computer went away with: it says so while the request
  // still waits there, and goes again only at a press.
  const lost = useLostAnswer(computer, ask);
  const lostSent =
    lost?.sent.kind === "confirmation"
      ? lost.sent.resolution.decision === "confirmed"
        ? lost.sent.resolution.alternative
          ? request.alternative?.label
          : request.confirmLabel
        : declineOf(request)
      : undefined;
  const said =
    problem === "ended"
      ? "This request had already ended."
      : problem === "unreached"
        ? "The answer didn't reach Matter."
        : problem && !(lost && problem.code === COMPUTER_DIDNT_ANSWER)
          ? problemLine(problem)
          : undefined;
  return {
    note: [note, setNote] as const,
    value: [inputValue, setInputValue] as const,
    typed: [typed, setTyped] as const,
    sending,
    /** What to say of an answer that went lost, and of one refused. */
    troubles: [
      ...(lost && !sending ? [{ said: lostLine(lost, lostSent), role: "status" as const }] : []),
      ...(said ? [{ said, role: "alert" as const }] : []),
    ],
    setProblem,
    away,
    ready: armed && !sending && inputSatisfied && typedSatisfied,
    // Enter answers only what the person meant to answer with it.
    careful: request.danger === true || request.deliberate === true,
    masked: request.input?.secret === true,
    send,
    capture: touch.capture,
  };
}
