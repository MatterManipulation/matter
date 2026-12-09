import { useAtomValue } from "@effect/atom-react/Hooks";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { problemLine } from "../../sdk/errors.ts";
import { stepOf } from "../engine-standing.ts";
import { agentRequestAtom, agentViewAtom } from "../shell/agent.ts";
import { keepPersonAtom, personAtom } from "../shell/person.ts";
import { SHOWN_NOW } from "../shell/settings.ts";
import { useRequest } from "../shell/use-request.ts";
import type { useConversationOpens } from "../use-matter-conversation.ts";
import { greetingDue, stepAfter } from "./first-open.ts";
import { useOnboarding } from "./use-onboarding.ts";

/**
 * The first open, as Matter's page holds it (`useOnboarding`): whether the
 * windows show yet, the person it names, the end of each of its cards, and
 * the agent's greeting once it is over.
 */
export function useFirstOpen({
  ownId,
  conversation: { openConversation },
}: {
  ownId: string;
  conversation: ReturnType<typeof useConversationOpens>;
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
  const markHidden = firstOpen.markHidden;
  const person = useAtomValue(personAtom(ownId));
  const keepPerson = useRequest(keepPersonAtom(ownId));
  // A first open's card ends, by its Next or its Later: the last opens Matter's
  // conversation, where the agent greets the person (`greetingDue`).
  const advanceFirstOpen = () => {
    const next = stepAfter(onboarding.step);
    firstOpen.advance();
    if (next === "done") openConversation(SHOWN_NOW);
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
    markHidden,
    person,
    keepPerson,
    advanceFirstOpen,
  };
}
