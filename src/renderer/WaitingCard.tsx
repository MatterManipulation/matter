import { useAtomValue } from "@effect/atom-react/Hooks";
import { askInFront, type SentAnswer, sendAnswer } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { useState, useSyncExternalStore } from "react";
import type { AgentPersonAct } from "../sdk/agent-controls.ts";
import type { ShownConversation } from "../sdk/desktop.ts";
import type { Problem } from "../sdk/errors.ts";
import { type Connection, type Connections, connectionOf } from "./connections.ts";
import { unreached } from "./shell/computers.ts";
import { waitingAtom } from "./shell/facts.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import { useWaiting } from "./use-waiting.ts";
import { WaitingDialog } from "./WaitingDialog.tsx";
import {
  type AgentItem,
  conversationOf,
  drawnAsks,
  shownAskOf,
  type WaitingItem,
} from "./waiting.ts";

/**
 * What waits for the person on every computer the page holds: the items,
 * the card's own state (`useWaiting`: put away, picked), the asks windows
 * draw in place (`drawnAsks`), and how an answer on the card goes to the
 * computer that asked.
 */
export function useWaitingAsks(registry: AtomRegistry.AtomRegistry, held: Connections) {
  /** The person's answer on the card to `item`, from this trusted window, to
   * its computer alone, as it is connected when they answer: one it didn't
   * take says why, and one lost on the way stays known (`sendAnswer`), as
   * the conversation's panel's does. */
  const answerOn = (
    item: WaitingItem,
    sent: SentAnswer,
    send: (connection: Connection) => Promise<{ ok: boolean; problem?: Problem }>,
  ) => {
    const connection = connectionOf(registry.get(connectionsAtom), item.computer);
    return sendAnswer(
      { computer: item.computer, name: connection?.computer.name },
      shownAskOf(item),
      sent,
      () =>
        connection
          ? send(connection)
          : Promise.resolve({ ok: false, problem: unreached(registry, item.computer) }),
    );
  };
  /** An agent's ask on the card answered, through its own owner there. */
  const answerAgent = (item: AgentItem, sent: SentAnswer, act: AgentPersonAct) =>
    answerOn(item, sent, ({ agent }) =>
      agent
        ? agent.act(conversationOf(item.owner), act)
        : Promise.resolve({ ok: false, problem: unreached(registry, item.computer) }),
    ).then((answered) => answered.ok);
  // What waits on every computer the page holds, each answered on its own.
  const waiting = useAtomValue(waitingAtom);
  const dialog = useWaiting(held.all, waiting);
  const [asks] = useState(drawnAsks);
  const drawn = useSyncExternalStore(asks.subscribe, asks.get);
  return { answerOn, answerAgent, waiting, dialog, asks, drawn };
}

/** What waits, as `useWaitingAsks` holds it. */
type WaitingAsks = ReturnType<typeof useWaitingAsks>;

/**
 * The waiting dialog on the small bar: each answer to its own computer, each
 * card drawn in its computer's scope.
 */
export function WaitingCard({
  asks: { answerOn, answerAgent, dialog },
  items,
  held,
  scopeOf,
  showConversation,
  shows,
  placed,
  showBar,
  closeHome,
}: {
  asks: WaitingAsks;
  /** What the card shows (`cardItems`). */
  items: readonly WaitingItem[];
  held: Connections;
  /** Draws a part in a held computer's scope. */
  scopeOf(connection: Connection, part: ReactNode): ReactNode;
  showConversation(conversation: ShownConversation, on: string): void;
  /** Whether a window in sight shows the conversation on its computer. */
  shows(conversation: ShownConversation, computer: string): boolean;
  /** Whether the page knows the conversation's place there. */
  placed(conversation: ShownConversation, computer: string): boolean;
  /** Opens the bar, or home, which lists what waits. */
  showBar(): void;
  /** Closes a phone's home, which would lie over the conversation Open goes to. */
  closeHome(): void;
}) {
  return (
    <WaitingDialog
      items={items}
      scope={(computer, part) => {
        const connection = connectionOf(held, computer);
        return connection ? scopeOf(connection, part) : part;
      }}
      answer={(item, resolution) =>
        answerOn(item, { kind: "confirmation", resolution }, ({ matter }) =>
          matter.confirmations.resolve(resolution),
        )
      }
      approve={(item, option, note) =>
        answerAgent(
          item,
          { kind: "approval", option },
          { op: "answer", approval: item.approval.id, option, ...(note ? { note } : {}) },
        )
      }
      reply={(item, reply) =>
        answerAgent(
          item,
          { kind: "question", reply },
          { op: "reply", question: item.question.id, reply },
        )
      }
      onLater={() => dialog.later(items)}
      go={(conversation, computer, ask) => {
        askInFront(computer, ask);
        closeHome();
        showConversation(conversation, computer);
      }}
      shows={shows}
      placed={placed}
      computerOf={(computer) =>
        held.all.length > 1 ? connectionOf(held, computer)?.computer.name : undefined
      }
      pick={dialog.picked}
      // Put away with it: the bar lists every one, over nothing the card says.
      onMore={() => {
        dialog.later(items);
        showBar();
      }}
    />
  );
}
