import { useCallback, useContext, useEffect, useSyncExternalStore } from "react";
import type { AgentEngine } from "../../sdk/agents.ts";
import { ConversationHostContext, type EngineRead } from "./host.ts";

/** An engine's choices as a pane draws them: being read for the first time,
 * or as the host's reads left them (`ConversationHost.engineReads`). */
export type PaneRead = { state: "loading" } | EngineRead;

const NOTHING = () => () => {};

/** An engine's catalogue where the conversation can't supply it: another
 * agent looked at, its own needing setup, read when the pane opens so its
 * download or sign-in step is current; or a subagent's, to name its model.
 * The pane holds nothing of its own: every pane draws the host's latest,
 * the choices read last at once and a newer read's answer in their place. */
export function useEngineOptions(engine: AgentEngine | undefined): PaneRead | undefined {
  const host = useContext(ConversationHostContext);
  const subscribe = useCallback(
    (listener: () => void) =>
      host && engine ? host.engineReads.subscribe(engine, listener) : NOTHING(),
    [host, engine],
  );
  const kept = useSyncExternalStore(subscribe, () =>
    host && engine ? host.engineReads.get(engine) : undefined,
  );
  useEffect(() => {
    if (!host || !engine) return;
    // Its answer, or why it failed, reaches every pane through the host's reads.
    host.engineOptions(engine).catch(() => {});
  }, [host, engine]);
  if (!engine) return undefined;
  if (!host) return { state: "ready", options: { options: [] } };
  return kept ?? { state: "loading" };
}
