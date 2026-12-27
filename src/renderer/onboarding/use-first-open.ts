import { useAtomValue } from "@effect/atom-react/Hooks";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { problemLine } from "../../sdk/errors.ts";
import { stepOf } from "../engine-standing.ts";
import { agentRequestAtom, agentViewAtom } from "../shell/agent.ts";
import { keepPersonAtom, personAtom } from "../shell/person.ts";
import { SHOWN_NOW } from "../shell/settings.ts";
import { useRequest } from "../shell/use-request.ts";
import type { useConversationOpens } from "../use-matter-conversation.ts";
import type { useWindowArea } from "../use-window-area.ts";
import { broughtBack, sentAway, shownIn } from "../window-area.ts";
import { greetingDue, stepAfter } from "./first-open.ts";
import { useOnboarding } from "./use-onboarding.ts";

/**
 * The first open, as Matter's page holds it (`useOnboarding`): whether the
 * windows show yet, the person it names, its replay from Settings, the end
 * of each of its cards, and the agent's greeting once it is over.
 */
export function useFirstOpen({
  ownId,
  conversation: { openConversation },
  windows: { area, windowed, change: changeArea },
}: {
  ownId: string;
  conversation: ReturnType<typeof useConversationOpens>;
  windows: ReturnType<typeof useWindowArea>;
}) {
  const askAgent = useRequest(agentRequestAtom(ownId));
  // The view alone: a word the agent streams re-renders its conversation, not every window.
  const agentView = useAtomValue(agentViewAtom);
  const firstOpen = useOnboarding();
  const onboarding = firstOpen.record;
  // The first open has the screen to itself: a window opened meanwhile waits
  // under it, on screen to no one (the person, agents, the conversation's
  // cards, notifications) until it ends.
  const workspaceShows = onboarding.step === "done";
  // Once the workspace has shown, the toast host stays mounted across Replay
  // so live toasts aren't drawn again and new ones don't wait for Replay to end.
  const [shownOnce, setShownOnce] = useState(workspaceShows);
  useEffect(() => {
    if (workspaceShows) setShownOnce(true);
  }, [workspaceShows]);
  const toastsMounted = workspaceShows || shownOnce;
  const markHidden = firstOpen.markHidden;
  const person = useAtomValue(personAtom(ownId));
  const keepPerson = useRequest(keepPersonAtom(ownId));
  // The first open again, from its start: Settings offers it. Every window
  // is sent away, Settings too, so it has the whole sky, as a first open does; the toggle
  // that sends them away brings them back together.
  const replayOnboarding = () => {
    firstOpen.replay();
    changeArea((current) => sentAway(current, shownIn(current, windowed)));
  };
  // A first open's card ends, by its Next or its Later: the last opens Matter's
  // conversation, where the agent greets the person (`greetingDue`).
  const advanceFirstOpen = () => {
    const next = stepAfter(onboarding.step);
    firstOpen.advance();
    if (next !== "done") return;
    // A replay ends where it was pressed: the windows it sent away come back,
    // the most recent in front. A first open sent none, and ends in the conversation.
    const back = broughtBack(area, shownIn(area, windowed));
    if (back === area) openConversation(SHOWN_NOW);
    else changeArea((current) => broughtBack(current, shownIn(current, windowed)));
  };
  // The greeting is tried once after first open. A refused attempt stays tried.
  const agentConnected = Boolean(
    agentView?.session &&
      stepOf(agentView.engines[agentView.session.engine], agentView.session).kind === "ready",
  );
  const greeting = useRef(false);
  const due = greetingDue({
    step: onboarding.step,
    greeted: onboarding.greeted,
    connected: agentConnected,
  });
  useEffect(() => {
    if (!due || greeting.current) return;
    greeting.current = true;
    firstOpen.greeted();
    void askAgent({ type: "greet" }).then((refused) => {
      if (refused) toast.error(problemLine(refused));
    });
  }, [due, askAgent, firstOpen.greeted]);
  return {
    firstOpen,
    onboarding,
    workspaceShows,
    toastsMounted,
    markHidden,
    person,
    keepPerson,
    replayOnboarding,
    advanceFirstOpen,
  };
}
