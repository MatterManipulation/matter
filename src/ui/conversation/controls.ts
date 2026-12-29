import { useContext, useEffect, useMemo, useState } from "react";
import type {
  AgentControlResult,
  AgentControlsBridge,
  AgentPersonAct,
  ForkRequest,
  TakeBackResult,
} from "../../sdk/agent-controls.ts";
import { matterFailure } from "../../sdk/coded-error.ts";
import {
  askedIn,
  type ConfirmationRequest,
  type ConfirmationResolution,
} from "../../sdk/confirmations.ts";
import {
  type ConversationAddress,
  type QuarkConversation,
  sameConversation,
} from "../../sdk/conversations.ts";
import { failureError, type Problem, problemOf } from "../../sdk/errors.ts";
import { type ConversationConnection, ConversationHostContext, NO_COMPUTER } from "./host.ts";
import { sendAnswer } from "./lost-answers.ts";
import type { ConversationRequest } from "./types.ts";

class AgentBridgeUnavailable extends matterFailure<AgentBridgeUnavailable>()(
  "AGENT_BRIDGE_UNAVAILABLE",
  {
    message: "Matter's agent controls are unavailable.",
    guidance: "Open this conversation in Matter.",
  },
) {}
class RequestsUnavailable extends matterFailure<RequestsUnavailable>()("REQUESTS_UNAVAILABLE", {
  message: "Matter's requests are unavailable.",
  guidance: "Open this conversation in Matter.",
}) {}

/** `call` on the conversation's computer's agents, its failure as one too. */
const throughBridge = async <T>(
  bridge: AgentControlsBridge | undefined,
  call: (bridge: AgentControlsBridge) => Promise<T>,
): Promise<T | { ok: false; problem: Problem }> => {
  try {
    if (!bridge) throw new AgentBridgeUnavailable();
    return await call(bridge);
  } catch (error) {
    return { ok: false, problem: problemOf(error) };
  }
};

/** What the person does in a conversation, on its own computer's agents
 * (`ConversationConnection`): the same functions while that connection
 * stays. */
export interface ConversationControls {
  act(owner: ConversationAddress, act: AgentPersonAct): Promise<AgentControlResult>;
  /** The person's message Stop gave back, for this box if it asks first. */
  takeBack(owner: ConversationAddress, message: string): Promise<TakeBackResult>;
  /** One of the person's messages whole, for Edit. */
  copyBack(owner: ConversationAddress, message: string): Promise<TakeBackResult>;
  /** Opens a path a message carries in the person's own app for it: one
   * inside `owner`'s folder only (`FILE_OUTSIDE` otherwise). */
  openFile(owner: ConversationAddress, path: string): Promise<AgentControlResult>;
  /** The files and folders that best fit `query` under the folder `owner`'s
   * agent works in, as `@` offers them. */
  findInFolder(
    owner: ConversationAddress,
    query: string,
  ): ReturnType<AgentControlsBridge["files"]["find"]> | Promise<{ ok: false; problem: Problem }>;
  /** New chat from here (a fork), from a finished turn of a quark's agent, `owner`. */
  fork(
    owner: QuarkConversation,
    request: ForkRequest,
  ): ReturnType<AgentControlsBridge["fork"]> | Promise<{ ok: false; problem: Problem }>;
  /** A side question's own conversation, started from `owner`'s context, and its end. */
  side: {
    open(
      owner: Extract<ConversationAddress, { kind: "matter" | "quark" }>,
    ): ReturnType<AgentControlsBridge["side"]["open"]> | Promise<{ ok: false; problem: Problem }>;
    close(side: Extract<ConversationAddress, { kind: "side" }>): Promise<AgentControlResult>;
  };
  /** Continue at reset: "continue", sent when the limit that failed `turn` resets. */
  continueAt(owner: ConversationAddress, turn: string): Promise<AgentControlResult>;
  /** Ends a schedule of the conversation, on its computer. */
  cancelSchedule(id: string): Promise<AgentControlResult>;
  /** Opens the copy Matter keeps of an attachment the person sent. */
  openAttachment(attachment: { id: string; name: string }): Promise<void>;
  /** The person's answer to a request waiting there, as the waiting card
   * sends it: `ok` false when it had already ended. */
  answerRequest(
    resolution: ConfirmationResolution,
  ): Promise<{ ok: true } | { ok: false; problem?: Problem }>;
}

/** The controls over `connection`. */
function controlsOver(connection: ConversationConnection): ConversationControls {
  const { agent, confirmations } = connection;
  const through = <T>(call: (bridge: AgentControlsBridge) => Promise<T>) =>
    throughBridge(agent, call);
  return {
    // An answer goes as the waiting card's does: one lost on the way stays known (`sendAnswer`).
    act: (owner, act) => {
      const going = () => through((bridge) => bridge.act(owner, act));
      if (act.op === "answer")
        return sendAnswer(
          connection,
          { owner, kind: "approval", id: act.approval },
          { kind: "approval", option: act.option },
          going,
        );
      if (act.op === "reply")
        return sendAnswer(
          connection,
          { owner, kind: "question", id: act.question },
          { kind: "question", reply: act.reply },
          going,
        );
      return going();
    },
    takeBack: (owner, message) => through((bridge) => bridge.takeBack(owner, message)),
    copyBack: (owner, message) => through((bridge) => bridge.copyBack(owner, message)),
    openFile: (owner, path) => through((bridge) => bridge.files.open(owner, path)),
    findInFolder: (owner, query) => through((bridge) => bridge.files.find(owner, query)),
    fork: (owner, request) => through((bridge) => bridge.fork(owner, request)),
    side: {
      open: (owner) => through((bridge) => bridge.side.open(owner)),
      close: (side) => through((bridge) => bridge.side.close(side)),
    },
    continueAt: (owner, turn) => through((bridge) => bridge.schedules.continueAt(owner, turn)),
    cancelSchedule: (id) => through((bridge) => bridge.schedules.remove(id)),
    openAttachment: async (attachment) => {
      const opened = await through((bridge) => bridge.openAttachment(attachment));
      if (!opened.ok) throw failureError(opened.problem);
    },
    answerRequest: (resolution) =>
      sendAnswer(
        connection,
        { kind: "confirmation", id: resolution.id },
        { kind: "confirmation", resolution },
        async (): Promise<{ ok: true } | { ok: false; problem?: Problem }> => {
          if (!confirmations) throw new RequestsUnavailable();
          const answered = await confirmations.resolve(resolution);
          return answered.ok
            ? { ok: true }
            : { ok: false, ...(answered.problem ? { problem: answered.problem } : {}) };
        },
      ),
  };
}

/** Nothing reachable: a conversation drawn outside Matter's page. */
const UNREACHED = controlsOver({
  computer: NO_COMPUTER,
  agent: undefined,
  confirmations: undefined,
  base: "",
});

/** The controls of the conversation's computer, as the host it is drawn
 * under reaches it. */
export function useControls(): ConversationControls {
  const connection = useContext(ConversationHostContext)?.connection;
  return useMemo(() => (connection ? controlsOver(connection) : UNREACHED), [connection]);
}

/** The person's act in the conversation it names, on its computer. */
export function usePersonAct() {
  return useControls().act;
}

/** The person's Stop of work under way, by the act that stops it, wherever it
 * is drawn: whether it is on its way, and the refusal that stays until the
 * next press. Done once the work stops: given more (`atWork`), it can be
 * stopped again. */
export function usePersonStop(
  owner: ConversationAddress | undefined,
  stops: AgentPersonAct,
  atWork = true,
) {
  const act = usePersonAct();
  const [going, setGoing] = useState(false);
  const [problem, setProblem] = useState<string>();
  if (going && !atWork) setGoing(false);
  const stop = async () => {
    if (!owner || going) return;
    setProblem(undefined);
    setGoing(true);
    const result = await act(owner, stops);
    if (result.ok) return;
    setProblem(result.problem.message);
    setGoing(false);
  };
  return { going, problem, stop };
}

/** The requests the calls of `conversation`'s agent raised, as cards for it:
 * main holds each, oldest first, and the waiting card shows it too, so
 * answering either closes both. None before it is read. */
export function useAskedConfirmations(
  conversation: ConversationAddress | undefined,
): ConversationRequest[] {
  const [waiting, setWaiting] = useState<readonly ConfirmationRequest[]>([]);
  const bridge = useContext(ConversationHostContext)?.connection.confirmations;
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    let pushed = false;
    const unsubscribe = bridge.subscribe((requests) => {
      pushed = true;
      if (live) setWaiting(requests);
    });
    // One that didn't arrive still waits on the waiting card, and the next push brings it.
    void bridge.snapshot().then(
      (requests) => {
        if (live && !pushed) setWaiting(requests);
      },
      () => {},
    );
    return () => {
      live = false;
      unsubscribe();
    };
  }, [bridge]);
  // Followed by value: each read gives its owner anew.
  const identity = conversation && JSON.stringify(conversation);
  return useMemo(() => {
    if (!identity) return [];
    const wanted = JSON.parse(identity) as ConversationAddress;
    return waiting.flatMap((request): ConversationRequest[] => {
      const asked = askedIn(request);
      return asked && sameConversation(wanted, asked)
        ? [{ owner: asked, kind: "confirmation", request }]
        : [];
    });
  }, [waiting, identity]);
}
