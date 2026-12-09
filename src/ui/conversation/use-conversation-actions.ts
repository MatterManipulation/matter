import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { AgentControlResult } from "../../sdk/agent-controls.ts";
import type { AgentState } from "../../sdk/agent-state.ts";
import { type ConversationAddress, targetKey } from "../../sdk/conversations.ts";
import type { OwnCommand } from "./Composer.tsx";
import { useControls } from "./controls.ts";
import { useConversationComputer } from "./host.ts";
import { ConversationKeeps, useWindowKeeps } from "./kept-per-computer.tsx";
import type { TranscriptActions } from "./turn-actions.tsx";

/** The actions this conversation offers, and the side question open beside it. */
export function useConversationActions(
  owner: ConversationAddress | undefined,
  state: AgentState | undefined,
  /** The engines the person has, as the page says now (`ConversationHost.engines`). */
  engines: AgentState["engines"],
  forks: boolean,
  sides: boolean,
  quoteInChat: ((text: string) => void) | undefined,
  chooseModel?: () => void,
  /** Send now of the messages named, as the conversation's window asks it. */
  sendNow?: (messages: string[]) => Promise<AgentControlResult>,
) {
  const controls = useControls();
  const computer = useConversationComputer();
  // Its side question is its window's to keep across a switch of computer
  // (`KeptPerComputer`); outside one, its own, ended with it.
  const [own] = useState(() => new ConversationKeeps());
  useEffect(() => () => own.end(), [own]);
  const keeps = useWindowKeeps() ?? own;
  // A side question asks nothing beside itself, nor does a helper, whose
  // parent is where the person asks.
  const asksBeside = sides && owner?.kind !== "side" && owner?.kind !== "helper";
  const conversation = owner && asksBeside ? targetKey(owner) : undefined;
  /** The side question open beside it. */
  const side = useSyncExternalStore(keeps.subscribe, () =>
    conversation === undefined ? undefined : keeps.shown(computer, conversation),
  );
  // Asked and ended over its computer's controls as they are now.
  useEffect(() => {
    if (conversation !== undefined) keeps.side(computer, conversation).over(controls.side);
  }, [keeps, computer, conversation, controls.side]);
  const cachedUntil = state?.forkCachedUntil;
  const engine = engines?.find((each) => each.id === state?.engine);
  /** Whether the conversation's engine answers a side question: one that
   * can't (OpenCode makes no throwaway copy) offers none; one not known yet
   * offers it, as before. */
  const sideable = engine?.side !== false;
  const sendNowKey = state?.sendNow?.join("\0") ?? "";
  // The same while the messages that wait are, so what reads it isn't drawn again with each word.
  const waitingNow = useMemo(() => (sendNowKey ? sendNowKey.split("\0") : undefined), [sendNowKey]);
  // With a turn running they wait in it, and Stop sends them as the next one;
  // with none, a usage limit holds them in the queue.
  const running = state?.running === true;
  const steered = running ? waitingNow : undefined;
  const held = running ? undefined : waitingNow;
  const cutOffHeld = state?.cutOffHeld;
  // The same while what it offers is, so what reads it isn't drawn again with each word.
  const actions = useMemo((): TranscriptActions => {
    if (!owner) return {};
    return {
      ...(chooseModel ? { chooseModel } : {}),
      ...(steered ? { waiting: new Set(steered) } : {}),
      ...(held && sendNow ? { held: { ids: new Set(held), send: () => sendNow(held) } } : {}),
      ...(cutOffHeld ? { cutOffHeld } : {}),
      // A fork is its quark's to show, as its fork hook kept it.
      ...(forks && owner.kind === "quark"
        ? {
            ...(cachedUntil !== undefined ? { forkCachedUntil: cachedUntil } : {}),
            fork: async (turn: string, summary: boolean) => {
              const forked = await controls.fork(owner, {
                turn,
                ...(summary ? { summary: true as const } : {}),
              });
              return forked.ok ? { ok: true as const } : forked;
            },
          }
        : {}),
      // Only an engine that can answer one offers it (`AgentEngineChoice.side`).
      ...(conversation === undefined ||
      !sideable ||
      owner.kind === "side" ||
      owner.kind === "helper"
        ? {}
        : {
            side: () => keeps.side(computer, conversation).ask(owner),
          }),
      continueAt: (turn) => controls.continueAt(owner, turn),
      continueCutOff: (turn) => controls.act(owner, { op: "continue-cut-off", turn }),
      cancelSchedule: controls.cancelSchedule,
      ...(quoteInChat ? { quoteInChat } : {}),
    };
  }, [
    owner,
    forks,
    sideable,
    cachedUntil,
    steered,
    held,
    cutOffHeld,
    sendNow,
    quoteInChat,
    chooseModel,
    controls,
    keeps,
    computer,
    conversation,
  ]);
  const { act } = controls;
  const planning = state?.mode?.plan !== undefined && state.mode.id === state.mode.plan;
  // Matter's own commands, offered before the engine's after `/`.
  const planMode = state?.mode?.plan;
  const ownCommands = useMemo<OwnCommand[]>(
    () =>
      // A helper runs in what its agent started it in: no plan of the person's.
      !owner || owner.kind === "side" || owner.kind === "helper"
        ? []
        : [
            ...(planMode
              ? [
                  {
                    name: "plan",
                    description: planning ? "Stop planning" : "Plan before changing anything",
                    run: () => act(owner, { op: "plan", on: !planning }),
                  },
                ]
              : []),
            ...(actions.side
              ? [
                  {
                    name: "side",
                    description: "Ask a side question without adding to the chat",
                    run: (): Promise<AgentControlResult> =>
                      actions.side?.() ?? Promise.resolve({ ok: true }),
                  },
                ]
              : []),
          ],
    [owner, planMode, planning, act, actions.side],
  );
  /** The side question's own panel closed it. */
  const sideClosed = () => {
    if (conversation !== undefined) keeps.side(computer, conversation).closed();
  };
  return { side, sideClosed, actions, ownCommands, sendNow: steered };
}
